import { openDB } from 'idb'

export const DB_NAME = 'dilidili'
export const DB_VERSION = 4
/** view/skip 事件保留天数；like/favorite 永久保留，避免影响收藏画像口径 */
export const EVENT_RETENTION_DAYS = 180

/**
 * 按版本递增的 schema 迁移：旧库打开时按 oldVersion→newVersion 逐级补齐，
 * 后续新增字段/索引只需追加一个迁移函数并提升 DB_VERSION。
 */
const MIGRATIONS = [
  // v1：初始表结构
  (db) => {
    const images = db.createObjectStore('images', { keyPath: 'id', autoIncrement: true })
    images.createIndex('hash', 'hash', { unique: true })
    images.createIndex('importedAt', 'importedAt')
    images.createIndex('isDeleted', 'isDeleted')

    const tags = db.createObjectStore('tags', { keyPath: 'id', autoIncrement: true })
    tags.createIndex('name', 'name', { unique: true })

    const imageTags = db.createObjectStore('imageTags', { keyPath: ['imageId', 'tagId'] })
    imageTags.createIndex('imageId', 'imageId')
    imageTags.createIndex('tagId', 'tagId')

    const events = db.createObjectStore('events', { keyPath: 'id', autoIncrement: true })
    events.createIndex('imageId', 'imageId')
    events.createIndex('createdAt', 'createdAt')

    db.createObjectStore('settings', { keyPath: 'key' })
  },
  // v2：补充维护/统计所需索引（事件类型、派生图版本）
  (db, tx) => {
    tx.objectStore('events').createIndex('type', 'type')
    tx.objectStore('images').createIndex('derivedVersion', 'derivedVersion')
  },
  // v3：持久化检索索引（可重建缓存，不进备份）
  (db) => {
    db.createObjectStore('searchIndex', { keyPath: 'id' })
  },
  // v4：允许同一内容哈希重复导入（hash 索引改为非唯一），重复记录用 isDuplicate 标注
  (db, tx) => {
    const images = tx.objectStore('images')
    images.deleteIndex('hash')
    images.createIndex('hash', 'hash')
  },
]

let dbPromise = null

export function getDB() {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db, oldVersion, newVersion, tx) {
        for (let v = oldVersion + 1; v <= newVersion; v++) {
          const migrate = MIGRATIONS[v - 1]
          if (migrate) migrate(db, tx)
        }
      },
    })
  }
  return dbPromise
}
