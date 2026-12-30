// P3-04 备份容器 v3：在现行 v2 容器外层叠加「可选 gzip 压缩 + 可选口令短语加密」。
// - 外层头记录 version=3 / schemaVersion=1 与算法标记；内层仍是完整 v2 容器，
//   因此恢复时只需解包外层再复用既有 restoreBinary，v2/json-v1 路径完全不动。
// - 加密采用 Web Crypto PBKDF2-SHA256 派生 AES-256-GCM 密钥，按 4 MiB 分块加密，
//   每块独立 IV 并把头摘要 + 块序号 + 偏移作为 AAD，避免整包入内存与块重排。

export const V3_MAGIC = 'FLUXBK3\n'
export const V3_VERSION = 3
export const SCHEMA_VERSION = 1
export const CHUNK_SIZE = 4 * 1024 * 1024
const MAX_HEADER_BYTES = 4096
const MAX_CHUNK_CIPHERTEXT = CHUNK_SIZE + 64
const SALT_BYTES = 16
const IV_PREFIX_BYTES = 4
const KDF_ITERATIONS = 120000

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const MAGIC_BYTES = encoder.encode(V3_MAGIC)

function createError(message, code) {
  const err = new Error(message)
  if (code) err.code = code
  return err
}

export function hasV3Magic(head) {
  return head?.length >= MAGIC_BYTES.length && MAGIC_BYTES.every((b, i) => head[i] === b)
}

function toBase64(bytes) {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary)
}

function fromBase64(text) {
  const binary = atob(text)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

async function* blobChunks(blob) {
  if (typeof blob.stream === 'function') {
    const reader = blob.stream().getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (value?.length) yield value
      }
    } finally {
      reader.releaseLock?.()
    }
  } else {
    yield new Uint8Array(await blob.arrayBuffer())
  }
}

function requireCrypto() {
  const crypto = globalThis.crypto
  if (!crypto?.subtle) throw createError('当前浏览器不支持备份加密（Web Crypto 不可用）', 'BACKUP_CRYPTO_UNAVAILABLE')
  return crypto
}

async function deriveKey(passphrase, salt, iterations) {
  const crypto = requireCrypto()
  const material = await crypto.subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, [
    'deriveKey',
  ])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: iterations || KDF_ITERATIONS, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

function ivForChunk(ivPrefix, index) {
  const iv = new Uint8Array(12)
  iv.set(ivPrefix, 0)
  new DataView(iv.buffer).setBigUint64(4, BigInt(index), false)
  return iv
}

async function aadForChunk(headerBytes, index, offset) {
  const crypto = requireCrypto()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', headerBytes))
  const aad = new Uint8Array(digest.length + 16)
  aad.set(digest, 0)
  const view = new DataView(aad.buffer)
  view.setUint32(digest.length, index, true)
  view.setBigUint64(digest.length + 4, BigInt(offset), false)
  return aad
}

async function concatToChunk(parts, size) {
  const out = new Uint8Array(size)
  let pos = 0
  for (const part of parts) {
    out.set(part, pos)
    pos += part.length
  }
  return out
}

/** 把完整 v2 Blob 打包为 v3 容器；compress 默认开启，passphrase 为空时不加密 */
export async function buildV3Backup({
  bodyBlob,
  passphrase = '',
  compress = true,
  onProgress,
  shouldCancel,
} = {}) {
  const encrypted = !!passphrase
  const crypto = encrypted ? requireCrypto() : null
  const canCompress = compress && typeof CompressionStream === 'function' && typeof Response === 'function'

  onProgress?.({ phase: 'package', current: 0, total: 1, name: '' })
  let payloadBlob = bodyBlob
  let compression = 'none'
  if (canCompress) {
    const stream = bodyBlob.stream().pipeThrough(new CompressionStream('gzip'))
    payloadBlob = await new Response(stream).blob()
    compression = 'gzip'
  }

  const header = {
    format: 'flux-backup',
    version: V3_VERSION,
    schemaVersion: SCHEMA_VERSION,
    encrypted,
    compression,
    cipher: encrypted ? 'AES-256-GCM' : 'none',
    kdf: encrypted ? 'PBKDF2-SHA256' : 'none',
    iterations: encrypted ? KDF_ITERATIONS : 0,
    chunkSize: CHUNK_SIZE,
    payloadBytes: bodyBlob.size,
    storedBytes: payloadBlob.size,
  }
  let key = null
  let ivPrefix = null
  if (encrypted) {
    const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES))
    ivPrefix = crypto.getRandomValues(new Uint8Array(IV_PREFIX_BYTES))
    header.salt = toBase64(salt)
    header.ivPrefix = toBase64(ivPrefix)
    key = await deriveKey(passphrase, salt, header.iterations)
  }
  const headerBytes = encoder.encode(JSON.stringify(header))
  if (headerBytes.length > MAX_HEADER_BYTES) throw createError('备份头信息过大，无法导出')
  const headerLen = new Uint8Array(4)
  new DataView(headerLen.buffer).setUint32(0, headerBytes.length, true)

  const parts = [MAGIC_BYTES, headerLen, headerBytes]
  if (!encrypted) {
    parts.push(payloadBlob)
    onProgress?.({ phase: 'done', current: 1, total: 1, name: '' })
    return { blob: new Blob(parts, { type: 'application/octet-stream' }), header }
  }

  let chunkIndex = 0
  let offset = 0
  let pending = []
  let pendingSize = 0
  const flush = async () => {
    if (!pendingSize) return
    const chunk = pendingSize === pending[0].length ? pending[0] : await concatToChunk(pending, pendingSize)
    const aad = await aadForChunk(headerBytes, chunkIndex, offset)
    const cipher = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: ivForChunk(ivPrefix, chunkIndex), additionalData: aad },
      key,
      chunk,
    )
    const len = new Uint8Array(4)
    new DataView(len.buffer).setUint32(0, cipher.byteLength, true)
    parts.push(len, cipher)
    offset += chunk.length
    chunkIndex++
    pending = []
    pendingSize = 0
    onProgress?.({ phase: 'encrypt', current: offset, total: payloadBlob.size, name: '' })
  }

  for await (const piece of blobChunks(payloadBlob)) {
    if (shouldCancel?.()) throw createError('已取消备份', 'BACKUP_CANCELLED')
    let pos = 0
    while (pos < piece.length) {
      const take = Math.min(piece.length - pos, CHUNK_SIZE - pendingSize)
      pending.push(piece.subarray(pos, pos + take))
      pendingSize += take
      pos += take
      if (pendingSize === CHUNK_SIZE) await flush()
    }
  }
  await flush()
  onProgress?.({ phase: 'done', current: 1, total: 1, name: '' })
  return { blob: new Blob(parts, { type: 'application/octet-stream' }), header }
}

/** 解包 v3 容器，返回内部完整 v2 Blob 与头信息；口令错误/缺失给出明确错误码 */
export async function unwrapV3Backup(file, head, { passphrase = '', onProgress, shouldCancel } = {}) {
  const headerLen = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(
    MAGIC_BYTES.length,
    true,
  )
  if (!headerLen || headerLen > MAX_HEADER_BYTES) throw createError('备份文件头损坏：头长度无效')
  const headerStart = MAGIC_BYTES.length + 4
  const dataStart = headerStart + headerLen
  if (dataStart > file.size) throw createError('备份文件不完整：缺少头信息')
  let header
  try {
    const raw = new Uint8Array(await file.slice(headerStart, dataStart).arrayBuffer())
    header = JSON.parse(decoder.decode(raw))
  } catch {
    throw createError('备份头解析失败')
  }
  if (
    header?.version !== V3_VERSION ||
    header?.schemaVersion !== SCHEMA_VERSION ||
    typeof header.encrypted !== 'boolean'
  ) {
    throw createError('不支持的备份版本')
  }
  if (!Number.isSafeInteger(header.payloadBytes) || header.payloadBytes < 0) {
    throw createError('备份头损坏：数据长度无效')
  }

  let storedBlob
  if (header.encrypted) {
    if (!passphrase) throw createError('此备份已加密，请输入口令短语', 'BACKUP_PASSPHRASE_REQUIRED')
    const crypto = requireCrypto()
    const salt = fromBase64(header.salt || '')
    const ivPrefix = fromBase64(header.ivPrefix || '')
    if (salt.length !== SALT_BYTES || ivPrefix.length !== IV_PREFIX_BYTES || !header.iterations) {
      throw createError('备份头损坏：加密参数无效')
    }
    const headerBytes = new Uint8Array(await file.slice(headerStart, dataStart).arrayBuffer())
    let key
    try {
      key = await deriveKey(passphrase, salt, header.iterations)
    } catch {
      throw createError('此浏览器不支持备份加密（PBKDF2 不可用）', 'BACKUP_CRYPTO_UNAVAILABLE')
    }
    const chunks = []
    let index = 0
    let offset = dataStart
    let plainBytes = 0
    try {
      while (offset < file.size) {
        if (shouldCancel?.()) throw createError('已取消备份', 'BACKUP_CANCELLED')
        const lenBuf = new Uint8Array(await file.slice(offset, offset + 4).arrayBuffer())
        if (lenBuf.length !== 4) throw new Error('incomplete')
        const cipherLen = new DataView(lenBuf.buffer).getUint32(0, true)
        if (!cipherLen || cipherLen > MAX_CHUNK_CIPHERTEXT || offset + 4 + cipherLen > file.size) {
          throw new Error('bad chunk')
        }
        const cipher = new Uint8Array(await file.slice(offset + 4, offset + 4 + cipherLen).arrayBuffer())
        const aad = await aadForChunk(headerBytes, index, offset - dataStart)
        const plain = new Uint8Array(
          await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: ivForChunk(ivPrefix, index), additionalData: aad },
            key,
            cipher,
          ),
        )
        chunks.push(plain)
        plainBytes += plain.length
        offset += 4 + cipherLen
        index++
        onProgress?.({ phase: 'decrypt', current: plainBytes, total: header.storedBytes || file.size, name: '' })
      }
      if (plainBytes !== header.storedBytes) throw new Error('size mismatch')
    } catch (err) {
      if (err?.code === 'BACKUP_CANCELLED') throw err
      throw createError('口令短语错误，或备份文件已损坏', 'BACKUP_PASSPHRASE_INVALID')
    }
    storedBlob = new Blob(chunks, { type: 'application/octet-stream' })
  } else {
    storedBlob = file.slice(dataStart)
  }

  let bodyBlob
  if (header.compression === 'gzip') {
    if (typeof DecompressionStream !== 'function' || typeof Response !== 'function') {
      throw createError('当前浏览器不支持解压此备份')
    }
    try {
      const stream = storedBlob.stream().pipeThrough(new DecompressionStream('gzip'))
      bodyBlob = await new Response(stream).blob()
    } catch {
      throw createError('备份解压失败：文件可能已损坏')
    }
  } else if (header.compression === 'none') {
    bodyBlob = storedBlob
  } else {
    throw createError('不支持的备份压缩方式')
  }
  if (bodyBlob.size !== header.payloadBytes) throw createError('备份文件不完整：数据长度不符')
  return { bodyBlob, header }
}
