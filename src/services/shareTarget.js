// P3-01 系统分享接收：清单声明 + 暂存区读写 + 分类工具。
// SW（public/share-target.js）与本页面共用同一套 IndexedDB 库名与存储结构，
// 接收的文件在用户确认前只进入暂存区，确认/取消后一律清理，不产生孤儿文件。

import { isSupportedImage } from '@/services/media/image'
import { isSupportedVideo } from '@/video/media/videoMedia'
import { SHARE_ACTION, SHARE_TARGET_MANIFEST } from './shareTargetManifest'

export { SHARE_ACTION, SHARE_TARGET_MANIFEST as shareTargetManifest }
export const SHARE_DB_NAME = 'flux-share-target'
export const SHARE_DB_VERSION = 1
export const SHARE_STORE = 'pending'
export const SHARE_ROUTE = '/share'
export const SHARE_MAX_AGE_MS = 10 * 60 * 1000

export function shareMediaType(file) {
  const name = String(file?.name || '')
  const type = String(file?.type || '').toLowerCase()
  if (type.startsWith('video/') || /\.(mp4|webm|mov|m4v)$/i.test(name)) return 'video'
  if (type.startsWith('image/') || /\.(jpe?g|png|gif|webp|heic|heif)$/i.test(name)) return 'image'
  return ''
}

export function isShareAcceptable(file) {
  const kind = shareMediaType(file)
  if (kind === 'image') return isSupportedImage(file)
  if (kind === 'video') return isSupportedVideo(file)
  return false
}

export function classifyShareRecords(records = []) {
  return records.map((rec) => {
    const mediaType = shareMediaType(rec)
    const supported = isShareAcceptable(rec)
    return {
      ...rec,
      mediaType,
      supported,
      selected: supported,
      reason: supported ? '' : '不支持的格式',
    }
  })
}

export function openShareDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前环境不支持分享暂存区'))
      return
    }
    const req = indexedDB.open(SHARE_DB_NAME, SHARE_DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(SHARE_STORE)) {
        const store = db.createObjectStore(SHARE_STORE, { keyPath: 'id', autoIncrement: true })
        store.createIndex('batchId', 'batchId', { unique: false })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error || new Error('打开分享暂存区失败'))
  })
}

/** 读取最新一批暂存文件，同时清理超过保留时限的旧批次 */
export async function loadLatestShareBatch(now = Date.now()) {
  const db = await openShareDB()
  try {
    const all = await new Promise((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE, 'readwrite')
      const store = tx.objectStore(SHARE_STORE)
      const req = store.getAll()
      req.onsuccess = () => {
        const records = req.result || []
        const stale = records.filter((r) => now - (r.addedAt || 0) > SHARE_MAX_AGE_MS).map((r) => r.id)
        for (const id of stale) store.delete(id)
        resolve(records.filter((r) => !stale.includes(r.id)))
      }
      req.onerror = () => reject(req.error)
    })
    if (!all.length) return null
    all.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
    const batchId = all[0].batchId
    return {
      batchId,
      addedAt: all[0].addedAt,
      records: all.filter((r) => r.batchId === batchId),
    }
  } finally {
    db.close()
  }
}

/** 用户确认或取消后清空整个暂存区，避免遗留旧批次在下次分享/打开时被误读 */
export async function clearShareBatch() {
  const db = await openShareDB()
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE, 'readwrite')
      tx.objectStore(SHARE_STORE).clear()
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

/** 将暂存记录还原为带文件名的 File，供现有导入管线复用 */
export function shareRecordToFile(rec) {
  if (typeof File === 'function') {
    return new File([rec.blob], rec.name, { type: rec.type || '', lastModified: rec.addedAt || Date.now() })
  }
  const file = rec.blob
  Object.defineProperties(file, {
    name: { value: rec.name },
    type: { value: rec.type || '' },
    lastModified: { value: rec.addedAt || Date.now() },
  })
  return file
}
