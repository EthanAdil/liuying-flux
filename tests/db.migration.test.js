import { openDB } from 'idb'
import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it, vi } from 'vitest'

describe('IndexedDB 版本迁移', () => {
  it('v1 旧库升级到 v2 时保留数据并补齐索引', async () => {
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

    expect(upgraded.version).toBe(2)
    expect(await db.allImages()).toHaveLength(1)
    expect(await db.allEvents()).toHaveLength(1)
    const tx = upgraded.transaction(['events', 'images'])
    expect(tx.objectStore('events').indexNames.contains('type')).toBe(true)
    expect(tx.objectStore('images').indexNames.contains('derivedVersion')).toBe(true)
    upgraded.close()
  })
})
