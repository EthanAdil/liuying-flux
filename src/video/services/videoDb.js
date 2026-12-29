import { openDB } from 'idb'
import { VIDEO_DB_NAME, VIDEO_DB_VERSION, VIDEO_STORE } from '../constants'

/**
 * 视频专用 IndexedDB 连接：独立库 dilidili-videos，不触碰主库 dilidili。
 * 这样既有图片查询（allImages）、迁移版本（v4 断言）与备份导出均不受影响。
 */
let dbPromise = null

export function getVideoDB() {
  if (!dbPromise) {
    dbPromise = openDB(VIDEO_DB_NAME, VIDEO_DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(VIDEO_STORE)) {
          const store = db.createObjectStore(VIDEO_STORE, { keyPath: 'id', autoIncrement: true })
          store.createIndex('hash', 'hash')
          store.createIndex('importedAt', 'importedAt')
          store.createIndex('isDeleted', 'isDeleted')
        }
      },
    })
  }
  return dbPromise
}

/** 仅测试使用：清除连接缓存，便于在独立 fake-indexeddb 实例下重新打开 */
export function resetVideoDBConnection() {
  dbPromise = null
}
