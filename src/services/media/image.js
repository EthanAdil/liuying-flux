// 图片媒体描述符与纯工具：集中图片格式识别、MIME 归一、派生规格与资源路径约定。
// 供媒体注册表、导入/备份/清理调用，避免图片规则在多个模块重复维护。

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
const MIME_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/heif': 'heif',
}

export const DERIVATIVE_SPECS = {
  small: { maxEdge: 1200, quality: 0.9 },
  medium: { maxEdge: 1920, quality: 0.94 },
}

/** 派生资源版本：低于该版本的历史图片会在后台按原图重新生成 */
export const DERIVED_VERSION = 2

const ESTIMATE_RATIO = 1.6 // 原图 + 两档 WebP 派生图的保守体积估算倍率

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

export function normalizeImageMime(file) {
  const type = normalizeType(file?.type)
  return IMAGE_MIME[type] || IMAGE_EXT[extOfName(file)] || 'image/jpeg'
}

/** 动图识别：导入时提示「仅保留首帧」，与静态派生图行为保持一致 */
export function isGifFile(file) {
  return normalizeType(file?.type) === 'image/gif' || extOfName(file) === 'gif'
}

/** HEIC / HEIF 识别：文件选择器允许该类扩展名，但当前浏览器通常无法解码 */
export function isHeicFile(file) {
  const type = normalizeType(file?.type)
  const ext = extOfName(file)
  return type === 'image/heic' || type === 'image/heif' || ext === 'heic' || ext === 'heif'
}

export function imageExtensionOfMime(mime) {
  return MIME_EXT[mime] || 'img'
}

export function imagePathsOfHash(hash) {
  const base = `${hash.slice(0, 2)}/${hash}`
  return {
    base,
    small: `${base}_s.webp`,
    medium: `${base}_m.webp`,
  }
}

/** 图片记录在 OPFS 中的全部资源路径（含为视频预留的 posterPath，旧图片该字段为空） */
export function imageAssetPaths(record) {
  return [record?.fileHandle, record?.thumbSmall, record?.thumbMedium, record?.posterPath].filter(Boolean)
}

export function estimateImageBytes(file) {
  return (file?.size || 0) * ESTIMATE_RATIO
}

export const IMAGE_MEDIA = {
  type: 'image',
  label: '图片',
  accept: 'image/*',
  fileAccept:
    '.jpg,.jpeg,.png,.gif,.webp,.heic,.heif,image/jpeg,image/png,image/gif,image/webp,image/heic,image/heif',
  matches: isSupportedImage,
  normalizeMime: normalizeImageMime,
  estimateBytes: estimateImageBytes,
  assetPaths: imageAssetPaths,
  renderer: 'ImageStage',
  backup: { includeByDefault: true },
}
