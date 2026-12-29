// 视频媒体描述符与纯工具：集中格式识别、MIME 归一、资源路径、容量校验与展示格式化。
// 通过既有媒体注册表扩展点注册 video 描述符，不修改图片描述符与图片导入策略。

import { registerMedia } from '@/services/media/registry'
import {
  MAX_VIDEO_BYTES,
  VIDEO_ACCEPT,
  VIDEO_FILE_ACCEPT,
  VIDEO_MEDIA_TYPE,
} from '../constants'

const VIDEO_MIME = {
  'video/mp4': 'video/mp4',
  'video/x-m4v': 'video/mp4',
  'video/m4v': 'video/mp4',
  'video/webm': 'video/webm',
  'video/quicktime': 'video/quicktime',
  'video/ogg': 'video/ogg',
  'video/ogv': 'video/ogg',
}
const VIDEO_EXT = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
  ogg: 'video/ogg',
}
const GENERIC_TYPES = new Set(['', 'application/octet-stream', 'binary/octet-stream'])
const MIME_EXT = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/ogg': 'ogv',
}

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
 * 仅识别受支持的视频文件：
 * - 扩展名在白名单内：允许空 MIME、通用二进制（部分 Android 内容提供器）或 video/* MIME
 * - 无扩展名（如 Android content:// 临时文件）：按 video/* MIME 判断
 * - 其他（txt/pdf/图片/avi 等非白名单格式）一律拒绝
 */
export function isSupportedVideo(file) {
  if (!file) return false
  const type = normalizeType(file.type)
  const ext = extOfName(file)
  if (ext) {
    if (VIDEO_EXT[ext]) return GENERIC_TYPES.has(type) || type.startsWith('video/')
    return false
  }
  return type.startsWith('video/')
}

export function normalizeVideoMime(file) {
  const type = normalizeType(file?.type)
  if (VIDEO_MIME[type]) return VIDEO_MIME[type]
  if (type.startsWith('video/')) return type
  return VIDEO_EXT[extOfName(file)] || 'video/mp4'
}

export function videoExtensionOfMime(mime) {
  return MIME_EXT[mime] || 'mp4'
}

/** 与图片一致的内容寻址路径约定，但落在独立 OPFS 根目录 videos/ 下 */
export function videoPathsOfHash(hash) {
  const value = String(hash || '')
  const base = `${value.slice(0, 2)}/${value}`
  return { base, poster: `${base}_p.webp` }
}

/** 视频记录在 OPFS 中的全部资源路径（原文件 + 封面；不生成两档图片派生图） */
export function videoAssetPaths(record) {
  return [record?.fileHandle, record?.posterPath].filter(Boolean)
}

export function estimateVideoBytes(file) {
  return file?.size || 0
}

/** 按内容 hash 去重统计视频实际占用（重复导入共用同一份 OPFS 文件） */
export function videoUsageBytes(records) {
  const seen = new Set()
  let total = 0
  for (const rec of records || []) {
    if (!rec) continue
    const key = rec.hash || `id:${rec.id ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    total += Number(rec.size) || 0
  }
  return total
}

export function formatBytes(bytes) {
  const value = Number(bytes) || 0
  if (value <= 0) return '0 B'
  if (value >= 1024 * 1024 * 1024) return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`
  if (value >= 1024) return `${Math.round(value / 1024)} KB`
  return `${value} B`
}

export function formatDuration(ms) {
  const value = Number(ms) || 0
  if (value <= 0) return '0:00'
  const total = Math.floor(value / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const ss = String(s).padStart(2, '0')
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${ss}`
  return `${m}:${ss}`
}

/** 从文件名清洗出候选配文（去除扩展名、分隔符归一为空格） */
export function captionFromFileName(name) {
  const raw = String(name || '').trim()
  if (!raw) return ''
  const dot = raw.lastIndexOf('.')
  const base = dot > 0 ? raw.slice(0, dot) : raw
  return base.replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
}

/**
 * 导入前文件校验：格式白名单 + 非空 + 单文件硬上限。
 * 返回 { ok, code, message }，message 为可直接展示给用户的原因。
 */
export function validateVideoFile(file, { maxBytes = MAX_VIDEO_BYTES } = {}) {
  if (!file) return { ok: false, code: 'missing', message: '文件不存在' }
  if (!isSupportedVideo(file)) {
    return { ok: false, code: 'unsupported-format', message: '不支持的视频格式（仅支持 MP4 / WebM / MOV / OGG）' }
  }
  if (!(Number(file.size) > 0)) return { ok: false, code: 'empty', message: '文件为空' }
  if (Number(file.size) > maxBytes) {
    return {
      ok: false,
      code: 'too-large',
      message: `文件大小 ${formatBytes(file.size)} 超过单文件上限 ${formatBytes(maxBytes)}`,
    }
  }
  return { ok: true, code: 'ok', message: '' }
}

/**
 * 编码播放能力预检：注入 canPlayType（浏览器 video 元素方法）便于测试与降级。
 * 无 DOM 环境（如单元测试）默认放行，由后续解码阶段兜底。
 */
export function checkBrowserPlayable(mime, canPlayType) {
  if (typeof canPlayType !== 'function') return { ok: true, support: '' }
  let support = ''
  try {
    support = String(canPlayType(mime) || '')
  } catch {
    support = ''
  }
  return { ok: support !== '', support }
}

export const VIDEO_MEDIA = {
  type: VIDEO_MEDIA_TYPE,
  label: '视频',
  accept: VIDEO_ACCEPT,
  fileAccept: VIDEO_FILE_ACCEPT,
  matches: isSupportedVideo,
  normalizeMime: normalizeVideoMime,
  estimateBytes: estimateVideoBytes,
  assetPaths: videoAssetPaths,
  renderer: 'VideoStage',
  backup: { includeByDefault: false },
}

/** 幂等注册视频描述符：仅在视频模块加载时调用，不改变图片模块既有行为 */
export function registerVideoMedia() {
  return registerMedia(VIDEO_MEDIA)
}
