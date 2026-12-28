const IMAGE_DIR = 'images'

async function opfsRoot() {
  if (!navigator.storage?.getDirectory) {
    throw new Error('当前浏览器不支持 OPFS，请使用最新版 Chrome / Edge / Safari。')
  }
  return navigator.storage.getDirectory()
}

/** 校验相对路径，拒绝绝对路径、反斜杠与 `.`/`..` 片段，避免备份恢复时越界写入 */
function splitRelativePath(path) {
  if (typeof path !== 'string' || !path) throw new Error('无效的文件路径')
  if (path.includes('\\') || path.startsWith('/')) throw new Error('无效的文件路径')
  const parts = path.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error('无效的文件路径')
  }
  return parts
}

/** 按 '/' 逐级下钻目录，返回最后一层目录句柄与文件名；读取/删除不创建目录 */
async function resolveParent(path, { create = false } = {}) {
  const parts = splitRelativePath(path)
  const name = parts.pop()
  let dir = await (await opfsRoot()).getDirectoryHandle(IMAGE_DIR, { create })
  for (const part of parts) {
    dir = await dir.getDirectoryHandle(part, { create })
  }
  return { dir, name }
}

export async function writeFile(path, data) {
  const { dir, name } = await resolveParent(path, { create: true })
  const handle = await dir.getFileHandle(name, { create: true })
  const writable = await handle.createWritable()
  await writable.write(data)
  await writable.close()
}

/** 流式写入（备份恢复等大文件场景）：逐块写入，校验失败时 abort 丢弃临时写入 */
export async function writeFileStream(path, readable, { onChunk, verify } = {}) {
  const { dir, name } = await resolveParent(path, { create: true })
  const handle = await dir.getFileHandle(name, { create: true })
  const writable = await handle.createWritable()
  try {
    for await (const chunk of readable) {
      await writable.write(chunk)
      onChunk?.(chunk)
    }
    if (verify) await verify()
    await writable.close()
  } catch (err) {
    await writable.abort().catch(() => undefined)
    throw err
  }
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
  try {
    const { dir, name } = await resolveParent(path)
    await dir.removeEntry(name)
  } catch {
    /* 文件或目录不存在时视为已删除 */
  }
}

/**
 * 清理 OPFS 中未被任何图片记录引用的孤儿文件。
 * 默认跳过最近 24 小时的文件，避免误删其他标签页正在导入、尚未写库的文件。
 */
export async function pruneOrphanFiles(referencedPaths, { minAgeMs = 24 * 3600 * 1000, now = Date.now() } = {}) {
  const referenced = referencedPaths instanceof Set ? referencedPaths : new Set(referencedPaths || [])
  const result = { scanned: 0, kept: 0, removed: 0 }
  try {
    const root = await opfsRoot()
    const imagesDir = await root.getDirectoryHandle(IMAGE_DIR)
    async function walk(dir, prefix) {
      for await (const [name, entry] of dir.entries()) {
        const path = prefix ? `${prefix}/${name}` : name
        if (entry.kind === 'directory') {
          await walk(entry, path)
          continue
        }
        result.scanned++
        if (referenced.has(path)) {
          result.kept++
          continue
        }
        try {
          const file = await entry.getFile()
          if (minAgeMs > 0 && now - file.lastModified < minAgeMs) {
            result.kept++
            continue
          }
          await dir.removeEntry(name)
          result.removed++
        } catch {
          /* 并发删除或读取失败时跳过 */
        }
      }
    }
    await walk(imagesDir, '')
  } catch {
    /* OPFS 不可用或 images 目录尚不存在 */
  }
  return result
}

export async function sha256(data) {
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

/** 解码原图（显式按 EXIF 方向解码，兼容不支持该选项的旧浏览器） */
async function decodeImage(blob) {
  try {
    return await createImageBitmap(blob, { imageOrientation: 'from-image' })
  } catch {
    try {
      return await createImageBitmap(blob)
    } catch {
      throw new Error('图片无法解码（格式不受支持或文件已损坏）')
    }
  }
}

function createCanvas(width, height) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

function drawSmooth(ctx, source, sw, sh, dw, dh) {
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0, sw, sh, 0, 0, dw, dh)
}

/**
 * 按目标尺寸平滑缩放：大比例缩小时逐级折半绘制，
 * 避免浏览器单次双线性采样造成的发虚、锯齿与细节丢失。
 */
function renderScaled(source, targetW, targetH) {
  let current = source
  let curW = source.width
  let curH = source.height
  let temp = null
  while (curW >= targetW * 2 && curH >= targetH * 2) {
    const nextW = Math.max(targetW, Math.round(curW / 2))
    const nextH = Math.max(targetH, Math.round(curH / 2))
    const step = createCanvas(nextW, nextH)
    drawSmooth(step.getContext('2d'), current, curW, curH, nextW, nextH)
    if (temp) {
      temp.width = 0
      temp.height = 0
    }
    temp = step
    current = step
    curW = nextW
    curH = nextH
  }
  const out = createCanvas(targetW, targetH)
  drawSmooth(out.getContext('2d'), current, curW, curH, targetW, targetH)
  if (temp) {
    temp.width = 0
    temp.height = 0
  }
  return out
}

function encodeCanvas(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('图片编码失败'))),
      'image/webp',
      quality,
    )
  })
}

/**
 * 从原图一次性生成多档派生图（按长边限制，不放大），并返回原图真实像素尺寸。
 * - 以原图为唯一来源，避免「原图 → 1600 → 320/1080」多代有损压缩叠加导致的发虚与色偏
 * - 统一输出高画质 WebP；原图本身不超过目标尺寸时仅做一次高质量编码，不放大
 * - specs: { [key]: { maxEdge, quality } }
 */
export async function makeDerivatives(blob, specs) {
  const bitmap = await decodeImage(blob)
  const width = bitmap.width
  const height = bitmap.height
  const result = { width, height }
  try {
    for (const [key, spec] of Object.entries(specs)) {
      const scale = Math.min(1, spec.maxEdge / Math.max(width, height))
      const targetW = Math.max(1, Math.round(width * scale))
      const targetH = Math.max(1, Math.round(height * scale))
      const canvas = renderScaled(bitmap, targetW, targetH)
      const encoded = await encodeCanvas(canvas, spec.quality)
      canvas.width = 0
      canvas.height = 0
      result[key] = { blob: encoded, width: targetW, height: targetH }
    }
  } finally {
    bitmap.close?.()
  }
  return result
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
