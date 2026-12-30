import { eventRepo } from '../repositories/eventRepo'
import { mediaRepo } from '../repositories/mediaRepo'
import { tagRepo } from '../repositories/tagRepo'
import { settingRepo } from '../repositories/settingRepo'
import { backupRepo } from '../repositories/backupRepo'
import { pruneOrphanFiles, readFile, writeFile, writeFileStream } from './storage'
import { assetPathsOf } from './media/registry'
import { videoRepo } from '@/video/services/videoRepo'
import { readVideoFile, writeVideoFileStream, pruneOrphanVideoFiles } from '@/video/services/videoStorage'
import { videoAssetPaths } from '@/video/media/videoMedia'
import { resolveBackupScope } from './backupScope'
import { registerBackupFormat, resolveBackupFormat } from './backupFormats'
import { buildV3Backup, hasV3Magic, unwrapV3Backup } from './backupV3'
import { withWriteLock, WRITE_LOCKS } from './events/criticalSection'

export const BACKUP_FORMAT = 'flux-backup'
export const BACKUP_VERSION = 2
export const BACKUP_MAGIC = 'FLUXBK2\n'
const LEGACY_VERSION = 1

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const MAGIC_BYTES = encoder.encode(BACKUP_MAGIC)
const HEADER_SIZE = MAGIC_BYTES.length + 4
const MAX_MANIFEST_BYTES = 64 * 1024 * 1024

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[i] = c >>> 0
  }
  return table
})()

export function crc32Start() {
  return 0xffffffff
}

export function crc32Update(state, bytes) {
  let c = state
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  }
  return c >>> 0
}

export function crc32End(state) {
  return (state ^ 0xffffffff) >>> 0
}

export function crc32(bytes) {
  return crc32End(crc32Update(crc32Start(), bytes))
}

function createCancelledError() {
  const err = new Error('已取消备份')
  err.code = 'BACKUP_CANCELLED'
  return err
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

async function crcOfBlob(blob, onChunk) {
  let state = crc32Start()
  for await (const chunk of blobChunks(blob)) {
    state = crc32Update(state, chunk)
    onChunk?.(chunk.length)
  }
  return crc32End(state)
}

function assertSafePath(path) {
  if (typeof path !== 'string' || !path) throw new Error('备份包含无效文件路径')
  if (path.includes('\\') || path.startsWith('/')) throw new Error('备份包含无效文件路径')
  const parts = path.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error('备份包含无效文件路径')
  }
}

export function referencedPaths(images) {
  const seen = new Set()
  const out = []
  for (const img of images || []) {
    for (const path of assetPathsOf(img)) {
      if (path && !seen.has(path)) {
        seen.add(path)
        out.push(path)
      }
    }
  }
  return out
}

/** 视频记录在 OPFS videos/ 目录中的资源路径（原文件 + 封面） */
export function referencedVideoPaths(videos) {
  const seen = new Set()
  const out = []
  for (const video of videos || []) {
    for (const path of videoAssetPaths(video)) {
      if (path && !seen.has(path)) {
        seen.add(path)
        out.push(path)
      }
    }
  }
  return out
}

/** 收集导出所需数据；单独抽出便于测试与选择性导出扩展 */
async function collectData() {
  const [images, tags, events, imageTags, settings, videos] = await Promise.all([
    mediaRepo.allImages(),
    tagRepo.allTags(),
    eventRepo.allEvents(),
    tagRepo.allImageTags(),
    settingRepo.getAllSettings(),
    videoRepo.allVideos().catch(() => []),
  ])
  return { images, tags, imageTags, events, settings, videos }
}

/**
 * 导出备份为二进制容器：文件头 + manifest JSON + 原始文件顺序拼接。
 * 备份范围：includeFiles=false 仅元数据；默认仅包含图片文件；显式 includeVideos=true 时包含视频原文件与封面。
 * manifest 记录每个文件大小、CRC32 与偏移；视频文件条目带 root='videos' 以便恢复时写回视频 OPFS 目录。
 */
export async function exportBackup({
  includeFiles,
  includeVideos,
  scope,
  passphrase = '',
  compress = false,
  onProgress,
  shouldCancel,
} = {}) {
  const resolved = resolveBackupScope(scope !== undefined ? scope : { includeFiles, includeVideos })
  const includeFilesResolved = resolved.includeFiles
  const data = await collectData()
  const entries = []
  const skipped = []
  let offset = 0
  const collectVideoFiles = resolved.includeVideos

  if (includeFilesResolved) {
    const plans = referencedPaths(data.images).map((path) => ({ path, root: 'images' }))
    if (collectVideoFiles) {
      for (const path of referencedVideoPaths(data.videos)) plans.push({ path, root: 'videos' })
    }
    for (let i = 0; i < plans.length; i++) {
      if (shouldCancel?.()) throw createCancelledError()
      const { path, root } = plans[i]
      onProgress?.({ phase: 'read', current: i + 1, total: plans.length, name: path })
      let blob
      try {
        blob = root === 'videos' ? await readVideoFile(path) : await readFile(path)
      } catch {
        skipped.push(path)
        continue
      }
      const crc = await crcOfBlob(blob)
      if (shouldCancel?.()) throw createCancelledError()
      entries.push({ path, size: blob.size, crc32: crc, offset, blob, root })
      offset += blob.size
    }
  }

  const videoEntries = entries.filter((entry) => entry.root === 'videos')
  const manifest = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: Date.now(),
    appVersion: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '',
    scope: resolved.key,
    includeFiles: includeFilesResolved,
    includeVideos: collectVideoFiles,
    counts: {
      images: data.images.length,
      videos: data.videos.length,
      tags: data.tags.length,
      imageTags: data.imageTags.length,
      events: data.events.length,
      settings: data.settings.length,
      files: entries.length,
      imageFiles: entries.length - videoEntries.length,
      videoFiles: videoEntries.length,
    },
    data,
    files: entries.map(({ path, size, crc32: sum, offset: at, root }) => ({
      path,
      size,
      crc32: sum,
      offset: at,
      ...(root === 'videos' ? { root: 'videos' } : {}),
    })),
    skipped,
  }

  const manifestBytes = encoder.encode(JSON.stringify(manifest))
  if (manifestBytes.length > MAX_MANIFEST_BYTES) {
    throw new Error('备份元数据过大，无法导出')
  }
  const header = new Uint8Array(HEADER_SIZE)
  header.set(MAGIC_BYTES, 0)
  new DataView(header.buffer).setUint32(MAGIC_BYTES.length, manifestBytes.length, true)

  onProgress?.({ phase: 'package', current: entries.length, total: entries.length, name: '' })
  const v2Blob = new Blob([header, manifestBytes, ...entries.map((e) => e.blob)], {
    type: 'application/octet-stream',
  })
  if (passphrase || compress) {
    const v3 = await buildV3Backup({
      bodyBlob: v2Blob,
      passphrase,
      compress,
      onProgress,
      shouldCancel,
    })
    return { blob: v3.blob, manifest, skipped, format: 'fluxbackup-v3', header: v3.header }
  }
  onProgress?.({ phase: 'done', current: entries.length, total: entries.length, name: '' })
  return { blob: v2Blob, manifest, skipped }
}

export async function downloadBackup(options = {}) {
  const resolved = resolveBackupScope(
    options.scope !== undefined
      ? options.scope
      : { includeFiles: options.includeFiles, includeVideos: options.includeVideos },
  )
  const { blob, manifest, skipped, format, header } = await exportBackup({ ...options, scope: resolved.key })
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')
  const filename = `${resolved.prefix}-${stamp}.fluxbackup`
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  // 延迟回收，避免部分浏览器下载尚未开始就失效
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return { filename, size: blob.size, counts: manifest.counts, skipped, format, header }
}

function requireArray(source, key, label = '备份数据') {
  const value = source?.[key]
  if (!Array.isArray(value)) throw new Error(`${label}缺少 ${key}`)
  return value
}

function normalizeData(source, label = '备份数据') {
  const videos = source?.videos
  if (videos !== undefined && !Array.isArray(videos)) throw new Error(`${label}缺少 videos`)
  return {
    images: requireArray(source, 'images', label),
    tags: requireArray(source, 'tags', label),
    imageTags: requireArray(source, 'imageTags', label),
    events: requireArray(source, 'events', label),
    settings: requireArray(source, 'settings', label),
    // 旧版备份没有 videos 字段：恢复时保持当前视频库不变，避免误清用户已有视频
    videos: Array.isArray(videos) ? videos : null,
  }
}

async function replaceDatabaseData(data) {
  await backupRepo.replaceAllData(data)
  if (Array.isArray(data.videos)) {
    await videoRepo.replaceAllVideos(data.videos)
  }
}

function cleanupOrphans(images, videos = null) {
  const referenced = new Set(referencedPaths(images))
  pruneOrphanFiles(referenced, { minAgeMs: 0 }).catch(() => undefined)
  if (Array.isArray(videos)) {
    const videoReferenced = new Set(referencedVideoPaths(videos))
    pruneOrphanVideoFiles(videoReferenced, { minAgeMs: 0 }).catch(() => undefined)
  }
}

async function restoreBinary(file, header, { onProgress, shouldCancel } = {}) {
  const manifestLength = new DataView(header.buffer, header.byteOffset, header.byteLength).getUint32(
    MAGIC_BYTES.length,
    true,
  )
  if (!manifestLength || manifestLength > MAX_MANIFEST_BYTES) {
    throw new Error('备份文件头损坏：清单长度无效')
  }
  const dataStart = HEADER_SIZE + manifestLength
  if (dataStart > file.size) throw new Error('备份文件不完整：缺少清单')

  let manifest
  try {
    const raw = new Uint8Array(await file.slice(HEADER_SIZE, dataStart).arrayBuffer())
    manifest = JSON.parse(decoder.decode(raw))
  } catch {
    throw new Error('备份清单解析失败')
  }
  if (!manifest || manifest.version !== BACKUP_VERSION || !manifest.data) {
    throw new Error(`不支持的备份版本：${manifest?.version ?? '未知'}`)
  }
  const data = normalizeData(manifest.data)
  const files = Array.isArray(manifest.files) ? manifest.files : []
  for (const entry of files) {
    assertSafePath(entry?.path)
    const { size, crc32: sum, offset } = entry
    if (
      !Number.isSafeInteger(size) ||
      size < 0 ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(sum) ||
      sum < 0 ||
      sum > 0xffffffff ||
      dataStart + offset + size > file.size
    ) {
      throw new Error(`备份条目损坏：${entry.path}`)
    }
  }

  for (let i = 0; i < files.length; i++) {
    if (shouldCancel?.()) throw createCancelledError()
    const entry = files[i]
    onProgress?.({ phase: 'restore', current: i + 1, total: files.length, name: entry.path })
    const slice = file.slice(dataStart + entry.offset, dataStart + entry.offset + entry.size)
    if (slice.size !== entry.size) throw new Error(`备份文件不完整：${entry.path}`)
    let state = crc32Start()
    const options = {
      onChunk: (chunk) => {
        state = crc32Update(state, chunk)
      },
      verify: () => {
        if (crc32End(state) !== entry.crc32) {
          throw new Error(`备份文件校验失败：${entry.path}`)
        }
      },
    }
    if (entry.root === 'videos') {
      await writeVideoFileStream(entry.path, blobChunks(slice), options)
    } else {
      await writeFileStream(entry.path, blobChunks(slice), options)
    }
  }

  onProgress?.({ phase: 'database', current: 0, total: 1, name: '' })
  await replaceDatabaseData(data)
  cleanupOrphans(data.images, data.videos)
  onProgress?.({ phase: 'done', current: files.length, total: files.length, name: '' })
  return {
    images: data.images.length,
    videos: Array.isArray(data.videos) ? data.videos.length : 0,
    tags: data.tags.length,
    filesRestored: files.length,
    videoFilesRestored: files.filter((f) => f.root === 'videos').length,
    format: 'fluxbackup',
    metadataOnly: manifest.includeFiles === false,
  }
}

async function dataUrlToBlob(url) {
  if (typeof url !== 'string' || !url.startsWith('data:')) {
    throw new Error('备份文件数据格式无效')
  }
  const comma = url.indexOf(',')
  if (comma < 0) throw new Error('备份文件数据格式无效')
  const meta = url.slice(5, comma)
  const payload = url.slice(comma + 1)
  const mime = meta.replace(/;base64$/i, '') || 'application/octet-stream'
  const binary = atob(payload)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

/** 兼容旧版 JSON（v1，base64 图片）备份恢复，同样采用清空后单事务写入 */
async function restoreLegacyJson(file, { onProgress } = {}) {
  let payload
  try {
    payload = JSON.parse(await file.text())
  } catch {
    throw new Error('不是有效的流影备份文件')
  }
  if (!payload || typeof payload !== 'object') throw new Error('不是有效的流影备份文件')
  if (payload.version !== LEGACY_VERSION) {
    throw new Error(`不支持的备份版本：${payload.version ?? '未知'}`)
  }
  const data = normalizeData(payload)
  const files = requireArray(payload, 'files')
  for (let i = 0; i < files.length; i++) {
    const entry = files[i]
    assertSafePath(entry?.path)
    onProgress?.({ phase: 'restore', current: i + 1, total: files.length, name: entry.path })
    await writeFile(entry.path, await dataUrlToBlob(entry.data))
  }
  onProgress?.({ phase: 'database', current: 0, total: 1, name: '' })
  await replaceDatabaseData(data)
  cleanupOrphans(data.images, data.videos)
  onProgress?.({ phase: 'done', current: files.length, total: files.length, name: '' })
  return {
    images: data.images.length,
    videos: Array.isArray(data.videos) ? data.videos.length : 0,
    tags: data.tags.length,
    filesRestored: files.length,
    videoFilesRestored: 0,
    format: 'json-v1',
    metadataOnly: false,
  }
}

function hasBackupMagic(head) {
  return head.length >= MAGIC_BYTES.length && MAGIC_BYTES.every((byte, i) => head[i] === byte)
}

export async function restoreBackup(file, options = {}) {
  if (!file || typeof file.slice !== 'function' || typeof file.size !== 'number') {
    throw new Error('请选择备份文件')
  }
  const head = new Uint8Array(await file.slice(0, HEADER_SIZE).arrayBuffer())
  const handler = resolveBackupFormat(file, head)
  if (!handler) throw new Error('不是有效的流影备份文件')
  return withWriteLock(WRITE_LOCKS.RESTORE_BACKUP, () => handler.restore(file, head, options))
}

// 注册内置备份格式：v3 加密/压缩容器 → v2 二进制容器 → 旧版 JSON 兜底
registerBackupFormat({
  id: 'fluxbackup-v3',
  label: '流影加密/压缩备份',
  detect: (_file, head) => hasV3Magic(head),
  restore: async (file, head, options) => {
    const { bodyBlob, header } = await unwrapV3Backup(file, head, options)
    const innerHead = new Uint8Array(await bodyBlob.slice(0, HEADER_SIZE).arrayBuffer())
    const result = await restoreBinary(bodyBlob, innerHead, options)
    return {
      ...result,
      format: 'fluxbackup-v3',
      schemaVersion: header.schemaVersion,
      encrypted: header.encrypted,
      compression: header.compression,
    }
  },
})
registerBackupFormat({
  id: 'fluxbackup-v2',
  label: '流影二进制备份',
  detect: (_file, head) => hasBackupMagic(head),
  restore: (file, head, options) => restoreBinary(file, head, options),
})
registerBackupFormat({
  id: 'json-v1',
  label: '旧版 JSON 备份',
  detect: () => true,
  restore: (file, _head, options) => restoreLegacyJson(file, options),
})
