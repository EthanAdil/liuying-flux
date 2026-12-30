// 浏览器端视频转码压缩：canvas 抽帧 + MediaRecorder 重新编码为 WebM（VP9/VP8 + Opus）。
// 纯计算函数（尺寸/码率/格式选择）独立导出便于单元测试；真实录制依赖浏览器环境与用户手势。

export const TRANSCODE_PRESETS = [
  { key: '480', label: '480p', maxEdge: 480, hint: '更省空间' },
  { key: '720', label: '720p', maxEdge: 720, hint: '轻量清晰' },
  { key: '1080', label: '1080p', maxEdge: 1080, hint: '高清' },
  { key: 'original', label: '原分辨率', maxEdge: 4320, hint: '极清高码率' },
]

const RECORDER_MIME_CANDIDATES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
]

/** 按目标长边计算输出尺寸（偶数、不放大）与高质量目标码率 */
export function chooseTranscodeProfile({ width, height, maxEdge = 4320 } = {}) {
  const srcW = Math.max(2, Math.round(Number(width) || 0))
  const srcH = Math.max(2, Math.round(Number(height) || 0))
  const limit = Math.max(2, Number(maxEdge) || 4320)
  const scale = Math.min(1, limit / Math.max(srcW, srcH))
  const even = (v) => Math.max(2, Math.round(v / 2) * 2)
  const targetW = even(srcW * scale)
  const targetH = even(srcH * scale)
  // 目标码率约 6 bps/像素，钳制在 2Mbps ~ 32Mbps，优先保留细节、纹理与高运动画面
  const videoBitsPerSecond = Math.round(
    Math.min(32_000_000, Math.max(2_000_000, targetW * targetH * 6)),
  )
  return { width: targetW, height: targetH, videoBitsPerSecond, audioBitsPerSecond: 256_000 }
}

/** 选择浏览器支持的 WebM 录制编码（优先 VP9 + Opus，回退 VP8 / 裸 WebM） */
export function pickRecorderMime(isSupported) {
  const check =
    typeof isSupported === 'function'
      ? isSupported
      : (type) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)
  for (const mime of RECORDER_MIME_CANDIDATES) {
    try {
      if (check(mime)) return mime
    } catch {
      /* 忽略个别浏览器的探测异常 */
    }
  }
  return ''
}

/** 检测当前浏览器是否具备转码所需能力（需同时支持画布流、MediaRecorder 与音频捕获） */
export function transcodeSupport() {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { ok: false, reason: '当前环境不支持浏览器端转码' }
  }
  if (typeof MediaRecorder === 'undefined') {
    return { ok: false, reason: '当前浏览器不支持 MediaRecorder 转码' }
  }
  if (
    typeof HTMLCanvasElement === 'undefined' ||
    typeof HTMLCanvasElement.prototype.captureStream !== 'function'
  ) {
    return { ok: false, reason: '当前浏览器不支持画布视频流录制' }
  }
  const AC = window.AudioContext || window.webkitAudioContext
  if (!AC) return { ok: false, reason: '当前浏览器不支持保留音频的转码' }
  const mime = pickRecorderMime()
  if (!mime) return { ok: false, reason: '当前浏览器不支持 WebM 录制编码' }
  return { ok: true, mime }
}

function waitVideoEvent(video, okEvent, errorEvent = 'error', timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let timer = 0
    const cleanup = () => {
      clearTimeout(timer)
      video.removeEventListener(okEvent, onOk)
      video.removeEventListener(errorEvent, onErr)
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
    video.addEventListener(okEvent, onOk, { once: true })
    video.addEventListener(errorEvent, onErr, { once: true })
  })
}

/**
 * 在浏览器内把视频重新编码为 WebM（目标尺寸 + 码率由 chooseTranscodeProfile 决定）。
 * 说明：采用实时录制（耗时约等于视频时长），期间需保持页面在前台；
 * 通过 Canvas 抽帧 + MediaElementSource 音频流写入 MediaRecorder，画面/声音不经过扬声器。
 */
export async function transcodeVideoToWebm(file, { maxEdge = 4320, onProgress, shouldCancel } = {}) {
  if (!file) throw new Error('缺少视频文件')
  const support = transcodeSupport()
  if (!support.ok) throw new Error(support.reason)
  const mimeType = support.mime

  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.preload = 'auto'
  video.playsInline = true
  video.setAttribute('playsinline', '')
  video.src = url

  let audioCtx = null
  let sourceNode = null
  let streamDest = null
  let stream = null
  let recorder = null
  let raf = 0
  let finished = false

  try {
    if (video.readyState < 1) await waitVideoEvent(video, 'loadedmetadata')
    const srcW = Number(video.videoWidth) || 0
    const srcH = Number(video.videoHeight) || 0
    if (!srcW || !srcH) throw new Error('视频无法解码（未获取到有效画面尺寸）')
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0
    const profile = chooseTranscodeProfile({ width: srcW, height: srcH, maxEdge })

    const canvas = document.createElement('canvas')
    canvas.width = profile.width
    canvas.height = profile.height
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) throw new Error('无法创建画布上下文')
    // 缩放采样使用高质量平滑，避免降分辨率时边缘锯齿与细节糊化
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'

    // 音频捕获：MediaElementSource 仅连接 MediaStreamDestination，不外放声音
    const AC = window.AudioContext || window.webkitAudioContext
    audioCtx = new AC()
    await Promise.race([
      audioCtx.resume().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 400)),
    ])
    sourceNode = audioCtx.createMediaElementSource(video)
    streamDest = audioCtx.createMediaStreamDestination()
    sourceNode.connect(streamDest)

    // 优先按画布实际绘制帧（跟随 rAF，最高可达屏幕刷新率）输出，避免固定 30fps 截断高帧率片源
    let videoStream = canvas.captureStream(0)
    let manualFrames = typeof videoStream.getVideoTracks()[0]?.requestFrame === 'function'
    if (!manualFrames) {
      videoStream.getTracks().forEach((track) => track.stop())
      videoStream = canvas.captureStream(60)
    }
    stream = new MediaStream([
      ...videoStream.getVideoTracks(),
      ...streamDest.stream.getAudioTracks(),
    ])

    recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: profile.videoBitsPerSecond,
      audioBitsPerSecond: profile.audioBitsPerSecond,
    })
    const chunks = []
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data)
    }
    const stopped = new Promise((resolve) => {
      recorder.onstop = () => resolve()
    })
    const ended = new Promise((resolve, reject) => {
      video.addEventListener('ended', () => resolve(), { once: true })
      video.addEventListener('error', () => reject(new Error('视频解码失败，无法转码')), { once: true })
    })
    let cancelResolve = null
    const cancelPromise = new Promise((resolve) => {
      cancelResolve = resolve
    })

    const draw = () => {
      if (finished) return
      try {
        ctx.drawImage(video, 0, 0, profile.width, profile.height)
        if (manualFrames) videoStream.getVideoTracks()[0]?.requestFrame?.()
      } catch {
        /* 个别帧尚未就绪时跳过 */
      }
      raf = requestAnimationFrame(draw)
    }
    const onTime = () => {
      if (duration > 0) {
        onProgress?.({
          percent: Math.min(99, Math.round((video.currentTime / duration) * 100)),
          currentTime: video.currentTime,
          duration,
        })
      }
    }
    video.addEventListener('timeupdate', onTime)

    video.currentTime = 0
    recorder.start(1000)
    draw()
    try {
      await video.play()
    } catch {
      throw new Error('无法开始播放视频进行转码（请保持页面在前台并重试）')
    }

    let cancelled = false
    const guard = window.setInterval(() => {
      if (!cancelled && shouldCancel?.()) {
        cancelled = true
        try {
          video.pause()
        } catch {
          /* ignore */
        }
        cancelResolve?.()
      }
    }, 120)

    try {
      await Promise.race([ended, cancelPromise])
    } finally {
      window.clearInterval(guard)
      video.removeEventListener('timeupdate', onTime)
    }

    if (cancelled) {
      if (recorder.state !== 'inactive') recorder.stop()
      await stopped
      return { cancelled: true }
    }
    onProgress?.({ percent: 99, currentTime: duration, duration })
    finished = true
    if (recorder.state !== 'inactive') recorder.stop()
    await stopped
    const blob = new Blob(chunks, { type: mimeType.split(';')[0] || 'video/webm' })
    if (!blob.size) throw new Error('转码失败：未生成有效视频数据')
    onProgress?.({ percent: 100, currentTime: duration, duration })
    return {
      blob,
      mime: 'video/webm',
      mimeType,
      width: profile.width,
      height: profile.height,
      durationMs: Math.round(duration * 1000),
      audio: true,
    }
  } finally {
    finished = true
    if (raf) cancelAnimationFrame(raf)
    try {
      video.pause()
    } catch {
      /* ignore */
    }
    try {
      if (recorder && recorder.state !== 'inactive') recorder.stop()
    } catch {
      /* ignore */
    }
    try {
      stream?.getTracks?.().forEach((track) => track.stop())
    } catch {
      /* ignore */
    }
    try {
      sourceNode?.disconnect()
    } catch {
      /* ignore */
    }
    try {
      if (audioCtx) await audioCtx.close()
    } catch {
      /* ignore */
    }
    video.removeAttribute('src')
    try {
      video.load()
    } catch {
      /* ignore */
    }
    URL.revokeObjectURL(url)
  }
}
