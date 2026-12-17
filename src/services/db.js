import { openDB } from 'idb'

let dbPromise = null

export function getDB() {
  if (!dbPromise) {
    dbPromise = openDB('dilidili', 1, {
      upgrade(db) {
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
  /** 彻底删除图片时清理关联：标签关联与浏览事件一并移除，避免孤儿数据 */
  async deleteImageRelations(imageId) {
    const d = await getDB()
    const tx = d.transaction(['imageTags', 'events'], 'readwrite')
    const relKeys = await tx.objectStore('imageTags').index('imageId').getAllKeys(imageId)
    for (const key of relKeys) await tx.objectStore('imageTags').delete(key)
    const evKeys = await tx.objectStore('events').index('imageId').getAllKeys(imageId)
    for (const key of evKeys) await tx.objectStore('events').delete(key)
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
    const wanted = new Set(tagIds.map((t) => [imageId, t]))
    for (const key of existing) {
      if (!wanted.has(key)) await store.delete(key)
    }
    for (const key of wanted) {
      await store.put({ imageId: key[0], tagId: key[1], source: 'manual' })
    }
    await tx.done
  },

  async addEvent(event) {
    await (await getDB()).add('events', event)
  },
  async allEvents() {
    return (await getDB()).getAll('events')
  },

  async getSetting(key) {
    const row = await (await getDB()).get('settings', key)
    return row?.value
  },
  async setSetting(key, value) {
    await (await getDB()).put('settings', { key, value })
  },
}
