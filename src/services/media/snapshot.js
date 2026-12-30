// 保存当前画面：统一把图片原图或视频当前帧导出为图片文件并触发本地保存。
// 独立 PWA 无地址栏与系统另存为菜单，下载受限时由调用方给出可读兜底提示。

let activeVideoEl = null

/** 由当前在播的 VideoPlayer 注册其 <video> 元素；切走或卸载时自动注销 */
export function registerActiveVideo(el) {
  activeVideoEl = el || null
  return () => {
    if (activeVideoEl === el) activeVideoEl = null
  }
}

export function fileStem(name = '') {
  return (
    String(name)
      .replace(/\.[^.]+$/, '')
      .replace(/[\\/:*?"<>|\s：＊？＂＜＞｜]+/g, '-')
      .slice(0, 48) || 'flux'
  )
}

export function downloadImageBlob(blob, filename = 'flux-snapshot.png') {
  if (!blob || !blob.size) throw new Error('当前画面为空，无法保存')
  const url = URL.createObjectURL(blob)
  try {
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch (err) {
    URL.revokeObjectURL(url)
    throw err
  }
  return filename
}

/** 将视频当前帧绘制到 canvas 并导出 PNG；跨域画面会导致 canvas 污染，给出可读提示 */
export async function captureVideoFrame(el = activeVideoEl, filename = 'flux-frame.png') {
  if (!el || !el.videoWidth || !el.videoHeight) {
    throw new Error('视频画面尚未就绪，无法保存当前帧')
  }
  const canvas = document.createElement('canvas')
  canvas.width = el.videoWidth
  canvas.height = el.videoHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持画面导出')
  ctx.drawImage(el, 0, 0, canvas.width, canvas.height)
  let blob
  try {
    blob = await new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('当前帧导出失败'))), 'image/png')
    })
  } catch (err) {
    if (err?.name === 'SecurityError') throw new Error('当前视频画面受跨域限制，无法保存当前帧')
    throw err
  }
  return downloadImageBlob(blob, filename)
}
