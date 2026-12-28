import { beforeEach, describe, expect, it } from 'vitest'
import { DB_VERSION, db, getDB } from '@/services/db'

const STORES = ['images', 'tags', 'imageTags', 'events', 'settings']

beforeEach(async () => {
  const database = await getDB()
  const tx = database.transaction(STORES, 'readwrite')
  for (const name of STORES) await tx.objectStore(name).clear()
  await tx.done
})

describe('db 数据层', () => {
  it('schema 为 v2 且带新增维护索引', async () => {
    expect(DB_VERSION).toBe(2)
    const database = await getDB()
    expect(database.version).toBe(2)
    const tx = database.transaction(['events', 'images'])
    expect(tx.objectStore('events').indexNames.contains('type')).toBe(true)
    expect(tx.objectStore('images').indexNames.contains('derivedVersion')).toBe(true)
  })

  it('deleteImageCompletely 单次清理图片、标签关联与浏览事件', async () => {
    const id = await db.addImage({ hash: 'h1', importedAt: 1 })
    await db.setImageTags(id, [1, 2])
    await db.addEvent({ imageId: id, type: 'view', createdAt: 1 })
    await db.addEvent({ imageId: id, type: 'like', createdAt: 2 })

    await db.deleteImageCompletely(id)

    expect(await db.getImage(id)).toBeUndefined()
    expect(await db.tagsOfImage(id)).toEqual([])
    expect(await db.allEvents()).toHaveLength(0)
  })

  it('setImageTags 幂等并正确增删关联', async () => {
    const id = await db.addImage({ hash: 'h2', importedAt: 1 })
    await db.setImageTags(id, [1, 2])
    await db.setImageTags(id, [2, 3])
    await db.setImageTags(id, [3, 2])
    expect((await db.tagsOfImage(id)).sort()).toEqual([2, 3])
  })

  it('pruneOldViewEvents 仅删除过期的 view/skip，保留 like/favorite 与近期事件', async () => {
    const id = await db.addImage({ hash: 'h3', importedAt: 1 })
    const events = [
      { imageId: id, type: 'view', createdAt: 100 },
      { imageId: id, type: 'skip', createdAt: 200 },
      { imageId: id, type: 'like', createdAt: 100 },
      { imageId: id, type: 'favorite', createdAt: 100 },
      { imageId: id, type: 'view', createdAt: 9000 },
    ]
    for (const ev of events) await db.addEvent(ev)

    const removed = await db.pruneOldViewEvents(5000)

    expect(removed).toBe(2)
    const rest = await db.allEvents()
    expect(rest.map((e) => e.type).sort()).toEqual(['favorite', 'like', 'view'])
    expect(await db.countEvents()).toBe(3)
  })

  it('recordViewEvent 与 setFavoriteWithEvent 事务内同步计数与事件', async () => {
    const id = await db.addImage({
      hash: 'h4',
      importedAt: 1,
      viewCount: 0,
      lastViewedAt: 0,
      isFavorite: 0,
    })

    await db.recordViewEvent({ imageId: id, type: 'view', createdAt: 123, dwellMs: 3000 })
    let img = await db.getImage(id)
    expect(img.viewCount).toBe(1)
    expect(img.lastViewedAt).toBe(123)

    const first = await db.setFavoriteWithEvent(id, 1, 456)
    expect(first).toBe(true)
    img = await db.getImage(id)
    expect(img.isFavorite).toBe(1)
    let events = await db.allEvents()
    expect(events.filter((e) => e.type === 'like')).toHaveLength(1)

    // 取消收藏不写事件；再次喜欢写新的 like 事件
    await db.setFavoriteWithEvent(id, 0, 789)
    await db.setFavoriteWithEvent(id, 1, 999)
    events = await db.allEvents()
    expect(events.filter((e) => e.type === 'like')).toHaveLength(2)
  })
})
