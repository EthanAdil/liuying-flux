import { db } from './db'
import { generateCaption, readTakenAt } from './captioner'
import { dominantColor, makeThumbnail, sha256, storageUsage, writeFile } from './storage'

const SUPPORTED = /^image\/(jpeg|png|webp|gif|heic|heif)$/i
const MIN_FREE_BYTES = 30 * 1024 * 1024

export async function collectFromDirectory(handle) {
  const out = []
  async function walk(dir, prefix) {
    for await (const [name, entry] of dir.entries()) {
      const path = prefix ? `${prefix}/${name}` : name
      if (entry.kind === 'directory') {
        await walk(entry, path)
      } else {
        const file = await entry.getFile()
        if (SUPPORTED.test(file.type)) out.push({ file, path })
      }
    }
  }
  await walk(handle, '')
  return out
}

function extOf(mime) {
  const map = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/heic': 'heic',
    'image/heif': 'heif',
  }
  return map[mime] || 'img'
}

async function importOne(file) {
  const buffer = await file.arrayBuffer()
  const hash = await sha256(buffer)
  if (await db.getImageByHash(hash)) return 'duplicate'

  const blob = new Blob([buffer], { type: file.type || 'image/jpeg' })
  const full = await makeThumbnail(blob, 1600)
  const small = await makeThumbnail(full.blob, 320)
  const medium = await makeThumbnail(full.blob, 1080)

  const base = `${hash.slice(0, 2)}/${hash}`
  const originalPath = `${base}.${extOf(file.type)}`
  const smallPath = `${base}_s.webp`
  const mediumPath = `${base}_m.webp`

  await writeFile(originalPath, blob)
  await writeFile(smallPath, small.blob)
  await writeFile(mediumPath, medium.blob)

  const candidate = await generateCaption(blob, file.name)
  const color = await dominantColor(small.blob)

  await db.addImage({
    hash,
    mime: file.type || 'image/jpeg',
    width: full.width,
    height: full.height,
    size: file.size,
    originalName: file.name,
    fileHandle: originalPath,
    thumbSmall: smallPath,
    thumbMedium: mediumPath,
    caption: '',
    captionCandidate: candidate?.text ?? '',
    captionSource: candidate?.source ?? '',
    captionStatus: candidate ? 'candidate' : 'empty',
    dominantColor: color,
    sourceUrl: '',
    isFavorite: 0,
    isDeleted: 0,
    viewCount: 0,
    lastViewedAt: 0,
    takenAt: await readTakenAt(blob),
    importedAt: Date.now(),
  })
  return 'ok'
}

export async function importFiles(files, hooks = {}) {
  const { onProgress, shouldStop } = hooks
  const result = { imported: 0, duplicated: 0, failed: 0, errors: [], cancelled: false }
  const { quota, usage } = await storageUsage()
  let remaining = quota > 0 ? quota - usage : Number.POSITIVE_INFINITY
  const total = files.length

  for (let i = 0; i < total; i++) {
    const file = files[i]
    if (shouldStop?.()) {
      result.cancelled = true
      break
    }
    onProgress?.({
      index: i + 1,
      total,
      name: file.name,
      imported: result.imported,
      duplicated: result.duplicated,
      failed: result.failed,
    })
    if (!SUPPORTED.test(file.type)) {
      result.failed++
      result.errors.push(`${file.name}: 不支持的格式`)
      continue
    }
    if (remaining < MIN_FREE_BYTES) {
      result.failed++
      result.errors.push(`${file.name}: 存储空间不足`)
      continue
    }
    remaining -= file.size * 2
    try {
      const status = await importOne(file)
      if (status === 'ok') result.imported++
      else if (status === 'duplicate') result.duplicated++
      else result.failed++
    } catch (e) {
      result.failed++
      result.errors.push(`${file.name}: ${e instanceof Error ? e.message : '未知错误'}`)
    }
  }
  return result
}
