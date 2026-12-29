// 视频 OPFS 存储：独立根目录 videos/，路径规则与图片一致但互不干扰。
// 仅提供原始文件/封面的读写删除与容量估算，不挂接图片派生图逻辑。

import { VIDEO_OPFS_DIR } from '../constants'

async function videoRoot() {
  if (!navigator?.storage?.getDirectory) {
    throw new Error('当前浏览器不支持 OPFS，请使用最新版 Chrome / Edge / Safari。')
  }
  return navigator.storage.getDirectory()
}

/** 拒绝绝对路径、反斜杠与 `.`/`..` 片段，避免越界写入 */
function splitRelativePath(path) {
  if (typeof path !== 'string' || !path) throw new Error('无效的文件路径')
  if (path.includes('\\') || path.startsWith('/')) throw new Error('无效的文件路径')
  const parts = path.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error('无效的文件路径')
  }
  return parts
}

async function resolveParent(path, { create = false } = {}) {
  const parts = splitRelativePath(path)
  const name = parts.pop()
  let dir = await (await videoRoot()).getDirectoryHandle(VIDEO_OPFS_DIR, { create })
  for (const part of parts) {
    dir = await dir.getDirectoryHandle(part, { create })
  }
  return { dir, name }
}

export async function writeVideoFile(path, data) {
  const { dir, name } = await resolveParent(path, { create: true })
  const handle = await dir.getFileHandle(name, { create: true })
  const writable = await handle.createWritable()
  await writable.write(data)
  await writable.close()
}

export async function readVideoFile(path) {
  const { dir, name } = await resolveParent(path)
  const handle = await dir.getFileHandle(name)
  return handle.getFile()
}

/** 流式写入（备份恢复等大文件场景）：逐块写入，校验失败时 abort 丢弃临时写入 */
export async function writeVideoFileStream(path, readable, { onChunk, verify } = {}) {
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

export async function videoFileUrl(path) {
  return URL.createObjectURL(await readVideoFile(path))
}

export async function deleteVideoFile(path) {
  try {
    const { dir, name } = await resolveParent(path)
    await dir.removeEntry(name)
  } catch {
    /* 文件或目录不存在时视为已删除 */
  }
}

/**
 * 清理视频 OPFS 目录中未被任何视频记录引用的孤儿文件。
 * 默认跳过最近 24 小时的文件，避免误删其他标签页正在导入、尚未写库的文件。
 */
export async function pruneOrphanVideoFiles(referencedPaths, { minAgeMs = 24 * 3600 * 1000, now = Date.now() } = {}) {
  const referenced = referencedPaths instanceof Set ? referencedPaths : new Set(referencedPaths || [])
  const result = { scanned: 0, kept: 0, removed: 0 }
  try {
    const root = await videoRoot()
    const videosDir = await root.getDirectoryHandle(VIDEO_OPFS_DIR)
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
    await walk(videosDir, '')
  } catch {
    /* OPFS 不可用或 videos 目录尚不存在 */
  }
  return result
}

/** 浏览器存储配额估算；不可用或异常时返回 0（不阻塞导入） */
export async function videoStorageEstimate() {
  try {
    if (!navigator?.storage?.estimate) return { usage: 0, quota: 0 }
    const { usage = 0, quota = 0 } = await navigator.storage.estimate()
    return { usage, quota }
  } catch {
    return { usage: 0, quota: 0 }
  }
}
