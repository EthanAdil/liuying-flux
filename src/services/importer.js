import { db } from './db'
import { generateCaption, readTakenAt } from './captioner'
import { deleteFile, dominantColor, makeDerivatives, readFile, sha256, storageUsage, writeFile } from './storage'

const SUPPORTED = /^image\/(jpeg|png|webp|gif|heic|heif)$/i
const EXT_MIME = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
}
const MIN_FREE_BYTES = 30 * 1024 * 1024

/** 通用文件选择器（绕过 Android 相册权限）可能返回空 type，用扩展名兜底识别图片 */
export function isSupportedImage(file) {
  if (!file) return false
  if (SUPPORTED.test(file.type)) return true
  if (file.type) return false
  const ext = (file.name?.split('.').pop() || '').toLowerCase()
  return !!EXT_MIME[ext]
}

function extOfName(file) {
  return (file?.name?.split('.').pop() || '').toLowerCase()
}

function mimeOf(file) {
  if (SUPPORTED.test(file.type)) return file.type
  return EXT_MIME[extOfName(file)] || file.type || 'image/jpeg'
}

const VIDEO_EXT = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  '3gp': 'video/3gpp',
}

/** 视频导入界面预留：先识别常见视频，供导入面板分类展示 */
export function isSupportedVideo(file) {
  if (!file) return false
  if (/^video\//i.test(file.type)) return true
  if (file.type) return false
  return !!VIDEO_EXT[extOfName(file)]
}

/** 将选择器返回的文件按图片 / 视频 / 不支持分类，供导入面板预览与勾选 */
export function classifyPickedFiles(files) {
  const out = { images: [], videos: [], others: [] }
  for (const file of Array.from(files || [])) {
    if (isSupportedImage(file)) out.images.push(file)
    else if (isSupportedVideo(file)) out.videos.push(file)
    else out.others.push(file)
  }
  return out
}

/**
 * 派生图规格：
 * - small 1200px：即使 9:16 竖图在 3x 屏两列网格（约 636 物理像素宽）下也无需放大
 * - medium 1920px：虚化背景、预加载与兜底展示，高画质编码
 */
const DERIVATIVE_SPECS = {
  small: { maxEdge: 1200, quality: 0.9 },
  medium: { maxEdge: 1920, quality: 0.94 },
}

/** 派生资源版本：低于该版本的历史图片会在后台按原图重新生成 */
export const DERIVED_VERSION = 2

export async function collectFromDirectory(handle) {
  const out = []
  async function walk(dir, prefix) {
    for await (const [name, entry] of dir.entries()) {
      const path = prefix ? `${prefix}/${name}` : name
      if (entry.kind === 'directory') {
        await walk(entry, path)
      } else {
        const file = await entry.getFile()
        if (isSupportedImage(file)) out.push({ file, path })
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

function pathsOf(hash) {
  const base = `${hash.slice(0, 2)}/${hash}`
  return {
    base,
    small: `${base}_s.webp`,
    medium: `${base}_m.webp`,
  }
}

async function importOne(file) {
  const buffer = await file.arrayBuffer()
  const hash = await sha256(buffer)
  if (await db.getImageByHash(hash)) return 'duplicate'

  const mime = mimeOf(file)
  const blob = new Blob([buffer], { type: mime })
  // 以原图为唯一来源一次生成派生图，并记录真实像素尺寸（旧版误记了压缩后的尺寸）
  const derived = await makeDerivatives(blob, DERIVATIVE_SPECS)

  const { base, small: smallPath, medium: mediumPath } = pathsOf(hash)
  const originalPath = `${base}.${extOf(mime)}`
  const written = []

  try {
    await writeFile(originalPath, blob)
    written.push(originalPath)
    await writeFile(smallPath, derived.small.blob)
    written.push(smallPath)
    await writeFile(mediumPath, derived.medium.blob)
    written.push(mediumPath)

    const candidate = await generateCaption(blob, file.name)
    const color = await dominantColor(derived.small.blob)

    await db.addImage({
      hash,
      mime,
      width: derived.width,
      height: derived.height,
      size: file.size,
      originalName: file.name,
      fileHandle: originalPath,
      thumbSmall: smallPath,
      thumbMedium: mediumPath,
      derivedVersion: DERIVED_VERSION,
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
  } catch (err) {
    // 写库失败或中途异常时回收已写入的派生文件，避免留下孤儿文件；
    // 若并发导入已写入同 hash 记录，则保留共用文件，避免误删另一标签页的数据
    const exists = await db.getImageByHash(hash).catch(() => undefined)
    if (!exists) {
      for (const path of written) await deleteFile(path)
    }
    throw err
  }
}

/**
 * 旧版导入的图片：派生图经过多代有损压缩（先压到 1600 再压到 320/1080），
 * 且元数据记录的是压缩后的尺寸，导致展示发虚、网格缩略图模糊。
 * 这里按 OPFS 中的原图重新生成高画质派生图并修正真实尺寸。
 */
export async function upgradeImageAssets(image) {
  if (!image?.fileHandle) return null
  const original = await readFile(image.fileHandle)
  const derived = await makeDerivatives(original, DERIVATIVE_SPECS)
  const fallback = image.hash ? pathsOf(image.hash) : null
  const smallPath = image.thumbSmall || fallback?.small
  const mediumPath = image.thumbMedium || fallback?.medium
  if (!smallPath || !mediumPath) return null
  await writeFile(smallPath, derived.small.blob)
  await writeFile(mediumPath, derived.medium.blob)
  return {
    width: derived.width,
    height: derived.height,
    thumbSmall: smallPath,
    thumbMedium: mediumPath,
    derivedVersion: DERIVED_VERSION,
  }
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
    if (!isSupportedImage(file)) {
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
