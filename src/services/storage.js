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

// ---------- 流式 SHA-256（大文件分块哈希，避免整文件读入内存） ----------
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function rotr(x, n) {
  return ((x >>> n) | (x << (32 - n))) >>> 0
}

/** 轻量流式 SHA-256：输入分块任意，输出与 Web Crypto SHA-256 一致 */
export function createSha256() {
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ])
  const buffer = new Uint8Array(64)
  let bufferLen = 0
  let totalBytes = 0
  const w = new Uint32Array(64)

  function processBlock(block, offset) {
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4
      w[i] = ((block[j] << 24) | (block[j + 1] << 16) | (block[j + 2] << 8) | block[j + 3]) >>> 0
    }
    for (let i = 16; i < 64; i++) {
      const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0
      const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let a = h[0]
    let b = h[1]
    let c = h[2]
    let d = h[3]
    let e = h[4]
    let f = h[5]
    let g = h[6]
    let hh = h[7]
    for (let i = 0; i < 64; i++) {
      const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0
      const ch = ((e & f) ^ (~e & g)) >>> 0
      const temp1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0
      const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0
      const temp2 = (S0 + maj) >>> 0
      hh = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    h[0] = (h[0] + a) >>> 0
    h[1] = (h[1] + b) >>> 0
    h[2] = (h[2] + c) >>> 0
    h[3] = (h[3] + d) >>> 0
    h[4] = (h[4] + e) >>> 0
    h[5] = (h[5] + f) >>> 0
    h[6] = (h[6] + g) >>> 0
    h[7] = (h[7] + hh) >>> 0
  }

  function feed(data) {
    let i = 0
    if (bufferLen > 0) {
      const take = Math.min(64 - bufferLen, data.length)
      buffer.set(data.subarray(0, take), bufferLen)
      bufferLen += take
      i += take
      if (bufferLen === 64) {
        processBlock(buffer, 0)
        bufferLen = 0
      }
    }
    while (i + 64 <= data.length) {
      processBlock(data, i)
      i += 64
    }
    if (i < data.length) {
      buffer.set(data.subarray(i), 0)
      bufferLen = data.length - i
    }
  }

  return {
    update(data) {
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
      totalBytes += bytes.length
      feed(bytes)
    },
    digestHex() {
      const bitLen = totalBytes * 8
      const padLen = bufferLen < 56 ? 56 - bufferLen : 120 - bufferLen
      const pad = new Uint8Array(padLen + 8)
      pad[0] = 0x80
      const view = new DataView(pad.buffer)
      view.setUint32(padLen, Math.floor(bitLen / 0x100000000) >>> 0)
      view.setUint32(padLen + 4, bitLen >>> 0)
      feed(pad)
      let out = ''
      for (let i = 0; i < 8; i++) out += h[i].toString(16).padStart(8, '0')
      return out
    },
  }
}

/** 分块读取文件计算 SHA-256，避免大文件一次性读入 ArrayBuffer */
export async function sha256File(file, { onProgress, chunkSize = 4 * 1024 * 1024 } = {}) {
  const hasher = createSha256()
  const total = file.size || 0
  let processed = 0
  if (typeof file.stream === 'function') {
    const reader = file.stream().getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        hasher.update(value)
        processed += value.length
        onProgress?.(total ? Math.min(1, processed / total) : 0)
      }
    } finally {
      reader.releaseLock?.()
    }
  } else {
    for (let offset = 0; offset < total; offset += chunkSize) {
      const chunk = new Uint8Array(await file.slice(offset, offset + chunkSize).arrayBuffer())
      hasher.update(chunk)
      processed += chunk.length
      onProgress?.(total ? Math.min(1, processed / total) : 0)
    }
  }
  return hasher.digestHex()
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
  // 支持 OffscreenCanvas 且具备 convertToBlob 时优先使用，派生图解码/编码尽量离开主线程布局
  if (
    typeof OffscreenCanvas !== 'undefined' &&
    typeof OffscreenCanvas.prototype?.convertToBlob === 'function'
  ) {
    return new OffscreenCanvas(width, height)
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

function disposeCanvas(canvas) {
  try {
    canvas.width = 0
    canvas.height = 0
  } catch {
    /* 部分环境不允许重置 OffscreenCanvas 尺寸 */
  }
}

const yieldToMain = () => new Promise((resolve) => setTimeout(resolve, 0))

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
    if (temp) disposeCanvas(temp)
    temp = step
    current = step
    curW = nextW
    curH = nextH
  }
  const out = createCanvas(targetW, targetH)
  drawSmooth(out.getContext('2d'), current, curW, curH, targetW, targetH)
  if (temp) disposeCanvas(temp)
  return out
}

function encodeCanvas(canvas, quality) {
  if (typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob({ type: 'image/webp', quality })
  }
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
      disposeCanvas(canvas)
      result[key] = { blob: encoded, width: targetW, height: targetH }
      // 让出主线程，避免批量导入时连续派生图阻塞界面
      await yieldToMain()
    }
  } finally {
    bitmap.close?.()
  }
  return result
}

export async function dominantColor(blob) {
  try {
    const bitmap = await createImageBitmap(blob)
    const canvas = createCanvas(1, 1)
    const ctx = canvas.getContext('2d')
    ctx.drawImage(bitmap, 0, 0, 1, 1)
    bitmap.close()
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
    disposeCanvas(canvas)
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
