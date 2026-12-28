import { openDB } from 'idb'

export const DB_NAME = 'dilidili'
export const DB_VERSION = 2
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

export const db = {
  async allImages() {
    return (await getDB()).getAll('images')
  },
  async getImage(id) {
    return (await getDB()).get('images', id)
  },
  async getImageByHash(hash) {
    return (await getDB()).getFromIndex('images', 'hash', hash)
  },
  async addImage(image) {
    return (await getDB()).add('images', image)
  },
  async putImage(image) {
    await (await getDB()).put('images', image)
  },
  async deleteImage(id) {
    await (await getDB()).delete('images', id)
  },
  /** 彻底删除图片：元数据、标签关联与浏览事件在同一事务内移除，避免半完成状态 */
  async deleteImageCompletely(imageId) {
    const d = await getDB()
    const tx = d.transaction(['images', 'imageTags', 'events'], 'readwrite')
    const relKeys = await tx.objectStore('imageTags').index('imageId').getAllKeys(imageId)
    for (const key of relKeys) await tx.objectStore('imageTags').delete(key)
    const evKeys = await tx.objectStore('events').index('imageId').getAllKeys(imageId)
    for (const key of evKeys) await tx.objectStore('events').delete(key)
    await tx.objectStore('images').delete(imageId)
    await tx.done
  },

  async allTags() {
    return (await getDB()).getAll('tags')
  },
  async addTag(tag) {
    return (await getDB()).add('tags', tag)
  },
  async putTag(tag) {
    await (await getDB()).put('tags', tag)
  },
  async deleteTag(id) {
    const d = await getDB()
    const tx = d.transaction(['tags', 'imageTags'], 'readwrite')
    await tx.objectStore('tags').delete(id)
    const idx = tx.objectStore('imageTags').index('tagId')
    for (const rel of await idx.getAll(id)) {
      await tx.objectStore('imageTags').delete([rel.imageId, rel.tagId])
    }
    await tx.done
  },

  async tagsOfImage(imageId) {
    const d = await getDB()
    const rows = await d.getAllFromIndex('imageTags', 'imageId', imageId)
    return rows.map((r) => r.tagId)
  },
  async imagesOfTag(tagId) {
    const d = await getDB()
    const rows = await d.getAllFromIndex('imageTags', 'tagId', tagId)
    return rows.map((r) => r.imageId)
  },
  async setImageTags(imageId, tagIds) {
    const d = await getDB()
    const tx = d.transaction('imageTags', 'readwrite')
    const store = tx.objectStore('imageTags')
    const existing = await store.index('imageId').getAllKeys(imageId)
    const wanted = new Set(tagIds)
    const existingIds = new Set(existing.map((key) => key[1]))
    for (const key of existing) {
      if (!wanted.has(key[1])) await store.delete(key)
    }
    for (const tagId of wanted) {
      if (!existingIds.has(tagId)) await store.put({ imageId, tagId, source: 'manual' })
    }
    await tx.done
  },

  async addEvent(event) {
    await (await getDB()).add('events', event)
  },
  /** 写浏览事件并同步 viewCount/lastViewedAt，避免多次事务往返与状态不一致 */
  async recordViewEvent(event) {
    const d = await getDB()
    const tx = d.transaction(['events', 'images'], 'readwrite')
    const eventId = await tx.objectStore('events').add(event)
    const img = await tx.objectStore('images').get(event.imageId)
    if (img) {
      img.viewCount = (img.viewCount || 0) + 1
      img.lastViewedAt = event.createdAt
      await tx.objectStore('images').put(img)
    }
    await tx.done
    return eventId
  },
  /** 收藏写入与首次收藏的 like 事件在同一事务内完成，避免重复或漏记正向反馈 */
  async setFavoriteWithEvent(id, value, now) {
    const d = await getDB()
    const tx = d.transaction(['images', 'events'], 'readwrite')
    const imgStore = tx.objectStore('images')
    const img = await imgStore.get(id)
    if (!img) {
      await tx.done
      return false
    }
    const wasFavorite = !!img.isFavorite
    img.isFavorite = value
    await imgStore.put(img)
    if (value === 1 && !wasFavorite) {
      await tx.objectStore('events').add({ imageId: id, type: 'like', createdAt: now })
    }
    await tx.done
    return true
  },
  async allEvents() {
    return (await getDB()).getAll('events')
  },
  async countEvents() {
    return (await getDB()).count('events')
  },
  /**
   * 清理过期的 view/skip 事件（按半衰期 7 天计，180 天前权重已低于 1e-8）。
   * like/favorite 永久保留，避免历史收藏在画像中的口径变化。
   */
  async pruneOldViewEvents(cutoff) {
    const d = await getDB()
    const tx = d.transaction('events', 'readwrite')
    const index = tx.store.index('createdAt')
    let cursor = await index.openCursor(IDBKeyRange.upperBound(cutoff))
    let removed = 0
    while (cursor) {
      const type = cursor.value?.type
      if (type === 'view' || type === 'skip') {
        await cursor.delete()
        removed++
      }
      cursor = await cursor.continue()
    }
    await tx.done
    return removed
  },

  async getSetting(key) {
    const row = await (await getDB()).get('settings', key)
    return row?.value
  },
  async setSetting(key, value) {
    await (await getDB()).put('settings', { key, value })
  },
}
