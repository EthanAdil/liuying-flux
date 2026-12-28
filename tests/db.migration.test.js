import { openDB } from 'idb'
import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it, vi } from 'vitest'

describe('IndexedDB 版本迁移', () => {
  it('v1 旧库升级到 v4 时保留数据、补齐索引与检索缓存表，并允许同 hash 重复导入', async () => {
    vi.resetModules()
    globalThis.indexedDB = new IDBFactory()

    const v1 = await openDB('dilidili', 1, {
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
    await v1.put('images', { hash: 'old-hash', importedAt: 1, isDeleted: 0 })
    await v1.put('events', { imageId: 1, type: 'view', createdAt: 1 })
    v1.close()

    const { db, getDB } = await import('@/services/db')
    const upgraded = await getDB()

    expect(upgraded.version).toBe(4)
    expect(upgraded.objectStoreNames.contains('searchIndex')).toBe(true)
    expect(await db.allImages()).toHaveLength(1)
    expect(await db.allEvents()).toHaveLength(1)
    const tx = upgraded.transaction(['events', 'images'])
    expect(tx.objectStore('events').indexNames.contains('type')).toBe(true)
    expect(tx.objectStore('images').indexNames.contains('derivedVersion')).toBe(true)
    expect(tx.objectStore('images').index('hash').unique).toBe(false)
    await db.addImage({ hash: 'old-hash', importedAt: 2, isDeleted: 0, isDuplicate: 1 })
    expect(await db.getImagesByHash('old-hash')).toHaveLength(2)
    upgraded.close()
  })
})
