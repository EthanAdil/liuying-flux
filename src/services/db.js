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
  async getImagesByHash(hash) {
    return (await getDB()).getAllFromIndex('images', 'hash', hash)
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
  /** 将 sourceTagId 的图片关联迁移到 targetTagId 并删除源标签，同一事务完成 */
  async mergeTags(sourceTagId, targetTagId) {
    if (sourceTagId === targetTagId) throw new Error('不能合并到自身')
    const d = await getDB()
    const tx = d.transaction(['tags', 'imageTags'], 'readwrite')
    const tagStore = tx.objectStore('tags')
    const target = await tagStore.get(targetTagId)
    if (!target) {
      await tx.done
      throw new Error('目标标签不存在')
    }
    const relStore = tx.objectStore('imageTags')
    const rels = await relStore.index('tagId').getAll(sourceTagId)
    for (const rel of rels) {
      const nextKey = [rel.imageId, targetTagId]
      if (!(await relStore.get(nextKey))) {
        await relStore.put({ imageId: rel.imageId, tagId: targetTagId, source: rel.source || 'manual' })
      }
      await relStore.delete([rel.imageId, sourceTagId])
    }
    await tagStore.delete(sourceTagId)
    await tx.done
    return { moved: rels.length }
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
  /**
   * 批量添加/移除同一标签：单事务完成，返回实际发生变化的图片及其最新标签集合，
   * 供检索索引增量更新，避免 N 次事务与全量重建。
   */
  async setImageTagsBatch(ids, tagId, add) {
    const d = await getDB()
    const tx = d.transaction('imageTags', 'readwrite')
    const store = tx.objectStore('imageTags')
    const index = store.index('imageId')
    const changes = []
    for (const imageId of ids) {
      const keys = await index.getAllKeys(imageId)
      const has = keys.some((key) => key[1] === tagId)
      if (add && !has) {
        await store.put({ imageId, tagId, source: 'manual' })
        const after = await index.getAllKeys(imageId)
        changes.push({ imageId, tagIds: after.map((key) => key[1]) })
      } else if (!add && has) {
        await store.delete([imageId, tagId])
        const after = await index.getAllKeys(imageId)
        changes.push({ imageId, tagIds: after.map((key) => key[1]) })
      }
    }
    await tx.done
    return changes
  },
  /** 批量软删除到回收站：单事务更新全部图片，返回更新后的记录供索引同步 */
  async softDeleteMany(ids, deletedAt) {
    const d = await getDB()
    const tx = d.transaction('images', 'readwrite')
    const store = tx.objectStore('images')
    const updated = []
    for (const id of ids) {
      const img = await store.get(id)
      if (!img) continue
      img.isDeleted = 1
      img.deletedAt = deletedAt
      await store.put(img)
      updated.push(img)
    }
    await tx.done
    return updated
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
  /** 批量收藏/取消收藏：单事务写入并为首藏补 like 事件，避免批量操作 N 次事务 */
  async setFavoritesWithEvents(ids, value, now) {
    const d = await getDB()
    const tx = d.transaction(['images', 'events'], 'readwrite')
    const imgStore = tx.objectStore('images')
    const evStore = tx.objectStore('events')
    const changed = []
    for (const id of ids) {
      const img = await imgStore.get(id)
      if (!img) continue
      const wasFavorite = !!img.isFavorite
      img.isFavorite = value
      await imgStore.put(img)
      if (value === 1 && !wasFavorite) {
        await evStore.add({ imageId: id, type: 'like', createdAt: now })
      }
      changed.push(img)
    }
    await tx.done
    return changed
  },
  async allEvents() {
    return (await getDB()).getAll('events')
  },
  /** 按 createdAt 索引读取指定时间之后的事件（推荐指标等场景避免全量读取） */
  async eventsSince(ts) {
    return (await getDB()).getAllFromIndex('events', 'createdAt', IDBKeyRange.lowerBound(ts))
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
  async deleteSetting(key) {
    await (await getDB()).delete('settings', key)
  },
}
