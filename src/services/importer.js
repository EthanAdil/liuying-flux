import { db } from './db'
import { generateCaption, readTakenAt } from './captioner'
import {
  deleteFile,
  dominantColor,
  makeDerivatives,
  readFile,
  sha256File,
  storageUsage,
  writeFile,
} from './storage'

// 仅支持的图片格式（含常见 MIME 别名，修复部分系统把 PNG/JPG 标成 image/x-png、image/jpg 等导致上传失败）
const IMAGE_MIME = {
  'image/jpeg': 'image/jpeg',
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'image/png': 'image/png',
  'image/x-png': 'image/png',
  'image/apng': 'image/png',
  'image/gif': 'image/gif',
  'image/webp': 'image/webp',
  'image/heic': 'image/heic',
  'image/heif': 'image/heif',
}
const IMAGE_EXT = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  apng: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
}
const GENERIC_TYPES = new Set(['', 'application/octet-stream', 'binary/octet-stream'])
const MIN_FREE_BYTES = 30 * 1024 * 1024

function normalizeType(type) {
  return String(type || '')
    .split(';')[0]
    .trim()
    .toLowerCase()
}

function extOfName(file) {
  const name = file?.name || ''
  const dot = name.lastIndexOf('.')
  if (dot < 0) return ''
  return name.slice(dot + 1).trim().toLowerCase()
}

/**
 * 仅识别受支持的图片文件：
 * - 文件名为图片扩展名时，允许 MIME 为空、通用二进制（部分文件管理器/Android 内容提供器返回
 *   application/octet-stream）或标准图片 MIME；PNG 兼容 image/x-png、image/apng 等别名
 * - 无扩展名（如 Android content:// 临时文件名）时按图片 MIME 判断
 * - 其余（txt/pdf/视频等非图片扩展名或非图片 MIME）一律拒绝
 */
export function isSupportedImage(file) {
  if (!file) return false
  const type = normalizeType(file.type)
  const ext = extOfName(file)
  const mime = IMAGE_MIME[type]
  if (ext) {
    if (IMAGE_EXT[ext]) return GENERIC_TYPES.has(type) || !!mime
    return false
  }
  return !!mime
}

function mimeOf(file) {
  const type = normalizeType(file.type)
  return IMAGE_MIME[type] || IMAGE_EXT[extOfName(file)] || 'image/jpeg'
}

/**
 * 导入前重复检测：前端分块计算每个待导入图片的 SHA-256 内容哈希，
 * 与已完成写入图库的图片记录比对（暂存/失败/未写入完成的文件不参与比对）。
 * 返回与输入文件顺序对齐的 hashes，供后续导入阶段复用，避免重复读取。
 */
export async function checkImportDuplicates(files, hooks = {}) {
  const { onProgress, shouldStop } = hooks
  const list = Array.from(files || [])
  const existingByHash = new Map()
  for (const img of await db.allImages()) {
    if (img?.hash && !existingByHash.has(img.hash)) existingByHash.set(img.hash, img)
  }
  const hashes = new Array(list.length).fill('')
  const duplicates = []
  let cancelled = false
  const total = list.length

  for (let i = 0; i < total; i++) {
    const file = list[i]
    if (shouldStop?.()) {
      cancelled = true
      break
    }
    if (!isSupportedImage(file)) continue
    const report = (stageProgress) => {
      onProgress?.({
        index: i + 1,
        total,
        name: file.name,
        stage: 'check',
        stageProgress,
        percent: total ? Math.min(100, ((i + Math.min(1, stageProgress)) / total) * 100) : 0,
      })
    }
    report(0)
    try {
      const hash = await sha256File(file, { onProgress: (p) => report(p) })
      if (shouldStop?.()) {
        cancelled = true
        break
      }
      hashes[i] = hash
      const hit = existingByHash.get(hash)
      if (hit) {
        duplicates.push({
          index: i,
          name: file.name,
          hash,
          existingId: hit.id ?? null,
          existingName: hit.originalName || '',
        })
      }
    } catch {
      // 哈希失败不纳入重复结果，导入阶段会重新计算并给出对应错误
      report(1)
    }
  }
  return { cancelled, hashes, duplicates }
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

const ESTIMATE_RATIO = 1.6 // 原图 + 两档 WebP 派生图的保守体积估算倍率

/** 导入前总占用估算（仅统计支持的图片文件） */
export function estimateImportBytes(files) {
  let sum = 0
  for (const file of Array.from(files || [])) {
    if (isSupportedImage(file)) sum += (file.size || 0) * ESTIMATE_RATIO
  }
  return Math.round(sum)
}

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

/** 查找可复用的同哈希图片资源；确认原图与派生图都仍在 OPFS 才复用 */
async function findReusableAsset(images) {
  for (const img of images || []) {
    if (!img?.fileHandle || !img.thumbSmall || !img.thumbMedium) continue
    if (!img.width || !img.height) continue
    try {
      await Promise.all([
        readFile(img.fileHandle),
        readFile(img.thumbSmall),
        readFile(img.thumbMedium),
      ])
      return img
    } catch {
      /* 资源缺失时继续尝试其他同哈希记录或走完整导入流程 */
    }
  }
  return null
}

async function importOne(file, hooks = {}) {
  const { onStage, shouldStop, knownHash, allowDuplicates } = hooks
  onStage?.('hash', knownHash ? 1 : 0)
  // 分块流式计算哈希，避免大文件整体读入内存；导入前预检已算过时直接复用
  const hash = knownHash || (await sha256File(file, { onProgress: (p) => onStage?.('hash', p) }))
  if (shouldStop?.()) return { status: 'cancelled', bytesWritten: 0 }
  const existing = await db.getImagesByHash(hash)
  const duplicate = existing.length > 0
  if (duplicate && !allowDuplicates) return { status: 'duplicate', bytesWritten: 0 }

  if (duplicate) {
    // 同内容哈希的 OPFS 路径一致，复用已写入的原图与派生图，避免重复占用空间
    const source = await findReusableAsset(existing)
    if (source) {
      const captionCandidate = source.captionCandidate ?? ''
      await db.addImage({
        hash,
        mime: source.mime || mimeOf(file),
        width: source.width,
        height: source.height,
        size: file.size ?? source.size ?? 0,
        originalName: file.name,
        fileHandle: source.fileHandle,
        thumbSmall: source.thumbSmall,
        thumbMedium: source.thumbMedium,
        derivedVersion: source.derivedVersion || 1,
        caption: '',
        captionCandidate,
        captionSource: source.captionSource ?? '',
        captionStatus: captionCandidate ? 'candidate' : 'empty',
        dominantColor: source.dominantColor || '#888888',
        sourceUrl: '',
        isFavorite: 0,
        isDeleted: 0,
        isDuplicate: 1,
        duplicateOf: source.duplicateOf || source.id || null,
        viewCount: 0,
        lastViewedAt: 0,
        takenAt: source.takenAt ?? null,
        importedAt: Date.now(),
      })
      onStage?.('done', 1)
      return { status: 'ok', duplicate: true, bytesWritten: 0 }
    }
  }

  const mime = mimeOf(file)
  const blob = new Blob([file], { type: mime })
  onStage?.('derive', 0)
  // 以原图为唯一来源一次生成派生图，并记录真实像素尺寸（旧版误记了压缩后的尺寸）
  const derived = await makeDerivatives(blob, DERIVATIVE_SPECS)
  if (shouldStop?.()) return { status: 'cancelled', bytesWritten: 0 }

  const { base, small: smallPath, medium: mediumPath } = pathsOf(hash)
  const originalPath = `${base}.${extOf(mime)}`
  const written = []

  try {
    onStage?.('write', 0)
    await writeFile(originalPath, blob)
    written.push(originalPath)
    onStage?.('write', 0.35)
    await writeFile(smallPath, derived.small.blob)
    written.push(smallPath)
    onStage?.('write', 0.65)
    await writeFile(mediumPath, derived.medium.blob)
    written.push(mediumPath)
    onStage?.('meta', 0.9)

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
      isDuplicate: duplicate ? 1 : 0,
      duplicateOf: duplicate ? existing[0]?.duplicateOf || existing[0]?.id || null : null,
      viewCount: 0,
      lastViewedAt: 0,
      takenAt: await readTakenAt(blob),
      importedAt: Date.now(),
    })
    onStage?.('done', 1)
    return {
      status: 'ok',
      duplicate,
      bytesWritten: blob.size + derived.small.blob.size + derived.medium.blob.size,
    }
  } catch (err) {
    // 写库失败或中途异常时回收已写入的派生文件，避免留下孤儿文件；
    // 若已有同 hash 记录或并发导入写入，则保留共用文件，避免误删其他记录的数据
    const refs = await db.getImagesByHash(hash).catch(() => [])
    if (!refs.length) {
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
  const { onProgress, shouldStop, hashes = [], allowDuplicates = false } = hooks
  const list = Array.from(files || [])
  const result = {
    imported: 0,
    duplicated: 0,
    duplicateImported: 0,
    failed: 0,
    errors: [],
    cancelled: false,
    bytesImported: 0,
    estimatedBytes: estimateImportBytes(list),
    quotaWarning: false,
  }
  const { quota, usage } = await storageUsage()
  let remaining = quota > 0 ? quota - usage : Number.POSITIVE_INFINITY
  if (Number.isFinite(remaining) && remaining < MIN_FREE_BYTES + result.estimatedBytes) {
    result.quotaWarning = true
  }
  const total = list.length

  for (let i = 0; i < total; i++) {
    const file = list[i]
    if (shouldStop?.()) {
      result.cancelled = true
      break
    }
    const report = (stage, stageProgress = 0) => {
      onProgress?.({
        index: i + 1,
        total,
        name: file.name,
        imported: result.imported,
        duplicated: result.duplicated,
        duplicateImported: result.duplicateImported,
        failed: result.failed,
        stage,
        stageProgress,
        percent: total ? Math.min(100, ((i + Math.min(1, stageProgress)) / total) * 100) : 0,
      })
    }
    report('hash', 0)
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
    try {
      const res = await importOne(file, {
        onStage: report,
        shouldStop,
        knownHash: Array.isArray(hashes) ? hashes[i] : '',
        allowDuplicates,
      })
      if (res.status === 'ok') {
        result.imported++
        if (res.duplicate) result.duplicateImported++
        result.bytesImported += res.bytesWritten
        remaining -= res.bytesWritten
      } else if (res.status === 'duplicate') {
        result.duplicated++
      } else if (res.status === 'cancelled') {
        result.cancelled = true
        break
      } else {
        result.failed++
      }
    } catch (e) {
      result.failed++
      result.errors.push(`${file.name}: ${e instanceof Error ? e.message : '未知错误'}`)
    }
  }
  return result
}
