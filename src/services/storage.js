const IMAGE_DIR = 'images'

async function opfsRoot() {
  if (!navigator.storage?.getDirectory) {
    throw new Error('当前浏览器不支持 OPFS，请使用最新版 Chrome / Edge / Safari。')
  }
  return navigator.storage.getDirectory()
}

async function ensureImageDir() {
  return (await opfsRoot()).getDirectoryHandle(IMAGE_DIR, { create: true })
}

/** 按 '/' 逐级下钻目录，返回最后一层目录句柄与文件名 */
async function resolveParent(path) {
  const parts = path.split('/').filter(Boolean)
  const name = parts.pop()
  let dir = await ensureImageDir()
  for (const part of parts) {
    dir = await dir.getDirectoryHandle(part, { create: true })
  }
  return { dir, name }
}

export async function writeFile(path, data) {
  const { dir, name } = await resolveParent(path)
  const handle = await dir.getFileHandle(name, { create: true })
  const writable = await handle.createWritable()
  await writable.write(data)
  await writable.close()
}

export async function readFile(path) {
  const { dir, name } = await resolveParent(path)
  const handle = await dir.getFileHandle(name)
  return handle.getFile()
}

export async function fileUrl(path) {
  return URL.createObjectURL(await readFile(path))
}

export async function deleteFile(path) {
  const { dir, name } = await resolveParent(path)
  await dir.removeEntry(name).catch(() => undefined)
}

export async function sha256(data) {
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

export async function makeThumbnail(blob, maxEdge) {
  const bitmap = await createImageBitmap(blob)
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height))
  const w = Math.max(1, Math.round(bitmap.width * scale))
  const h = Math.max(1, Math.round(bitmap.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  ctx.drawImage(bitmap, 0, 0, w, h)
  bitmap.close()
  const out = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('缩略图生成失败'))), 'image/webp', 0.82)
  })
  return { blob: out, width: w, height: h }
}

export async function dominantColor(blob) {
  try {
    const bitmap = await createImageBitmap(blob)
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    const ctx = canvas.getContext('2d')
    ctx.drawImage(bitmap, 0, 0, 1, 1)
    bitmap.close()
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
    return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')
  } catch {
    return '#888888'
  }
}

export async function storageUsage() {
  if (!navigator.storage?.estimate) return { usage: 0, quota: 0 }
  const { usage = 0, quota = 0 } = await navigator.storage.estimate()
  return { usage, quota }
}

/** 是否已获得持久化存储（Chrome 下可显著降低数据被自动清理的概率） */
export async function storagePersisted() {
  if (!navigator.storage?.persisted) return false
  try {
    return await navigator.storage.persisted()
  } catch {
    return false
  }
}

/** 申请持久化存储；Chrome 会依据站点使用情况静默授予或拒绝 */
export async function requestPersistentStorage() {
  if (!navigator.storage?.persist) return { supported: false, persisted: false }
  try {
    if (await storagePersisted()) return { supported: true, persisted: true }
    const persisted = await navigator.storage.persist()
    return { supported: true, persisted }
  } catch {
    return { supported: true, persisted: false }
  }
}
