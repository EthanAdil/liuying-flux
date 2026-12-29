// 视频编码预检、元数据读取与封面抓帧。
// 使用离屏 <video> + canvas，不把整个视频读入内存；失败时清理 DOM 引用与对象 URL。

import {
  POSTER_MAX_EDGE,
  POSTER_QUALITY,
  POSTER_SEEK_RATIO,
  PROBE_TIMEOUT_MS,
} from '../constants'

/** 封面抓帧时间：约 10% 时长处，保留尾部 100ms 余量；未知/极短时长回退到 0 */
export function posterSeekMs(durationMs) {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return 0
  const target = durationMs * POSTER_SEEK_RATIO
  return Math.max(0, Math.min(target, Math.max(0, durationMs - 100)))
}

/** 封面尺寸按长边限制等比缩放，不放大 */
export function fitPosterSize(width, height, maxEdge = POSTER_MAX_EDGE) {
  if (!width || !height) return { width: 0, height: 0, scale: 1 }
  const scale = Math.min(1, maxEdge / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scale,
  }
}

/** 浏览器能否播放该 MIME：读取 video.canPlayType()，返回 '' 即不支持 */
export function canPlayVideoMime(mime) {
  if (typeof document === 'undefined') return { ok: true, support: '' }
  const el = document.createElement('video')
  const support = typeof el.canPlayType === 'function' ? el.canPlayType(mime) || '' : ''
  return { ok: support !== '', support }
}

function waitMediaEvent(target, eventName, errorEvent = 'error', timeoutMs = PROBE_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let timer = 0
    const cleanup = () => {
      clearTimeout(timer)
      target.removeEventListener(eventName, onOk)
      target.removeEventListener(errorEvent, onErr)
    }
    const onOk = () => {
      cleanup()
      resolve()
    }
    const onErr = () => {
      cleanup()
      reject(new Error('视频无法解码（格式不受支持或文件已损坏）'))
    }
    timer = setTimeout(() => {
      cleanup()
      reject(new Error('读取视频信息超时'))
    }, timeoutMs)
    target.addEventListener(eventName, onOk, { once: true })
    target.addEventListener(errorEvent, onErr, { once: true })
  })
}

function createPosterCanvas(width, height) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

function canvasToBlob(canvas, type, quality) {
  if (typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob({ type, quality })
  }
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), type, quality)
  })
}

/**
 * 读取视频时长与宽高，并尝试在约 10% 处抓一帧生成封面。
 * - 元数据读取/解码失败：抛错（导入阶段直接失败并提示，不导入黑屏）
 * - 封面生成失败：不阻塞记录创建，返回 posterBlob=null 与 posterError
 */
export async function probeVideo(file, { timeoutMs = PROBE_TIMEOUT_MS, onStage } = {}) {
  if (typeof document === 'undefined') throw new Error('当前环境不支持视频探测')
  const video = document.createElement('video')
  video.preload = 'metadata'
  video.muted = true
  video.playsInline = true
  video.setAttribute('playsinline', '')
  const url = URL.createObjectURL(file)
  video.src = url
  try {
    video.load?.()
    if (video.readyState < 1) await waitMediaEvent(video, 'loadedmetadata', 'error', timeoutMs)
    const width = Number(video.videoWidth) || 0
    const height = Number(video.videoHeight) || 0
    const durationSec = Number(video.duration)
    if (!width || !height) throw new Error('视频无法解码（未获取到有效画面尺寸）')
    const durationMs = Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec * 1000) : 0
    onStage?.('poster')

    let posterBlob = null
    let posterError = ''
    try {
      const seekSec = posterSeekMs(durationMs) / 1000
      if (seekSec > 0) {
        video.currentTime = seekSec
        await waitMediaEvent(video, 'seeked', 'error', timeoutMs)
      } else if (video.readyState < 2) {
        await waitMediaEvent(video, 'loadeddata', 'error', timeoutMs)
      }
      const size = fitPosterSize(width, height)
      const canvas = createPosterCanvas(size.width, size.height)
      const ctx = canvas.getContext('2d')
      ctx.drawImage(video, 0, 0, size.width, size.height)
      const blob = await canvasToBlob(canvas, 'image/webp', POSTER_QUALITY)
      if (blob && blob.size > 0) posterBlob = blob
      else posterError = '封面生成失败'
      try {
        canvas.width = 0
        canvas.height = 0
      } catch {
        /* 部分环境不允许重置 OffscreenCanvas 尺寸 */
      }
    } catch (e) {
      posterError = e instanceof Error ? e.message : '封面生成失败'
    }
    return { width, height, durationMs, posterBlob, posterError }
  } finally {
    try {
      video.pause?.()
    } catch {
      /* 忽略未开始播放时的暂停异常 */
    }
    video.removeAttribute('src')
    video.load?.()
    URL.revokeObjectURL(url)
  }
}
