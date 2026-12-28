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
  it('schema 为 v4 且带维护索引、检索索引缓存表与非唯一 hash 索引', async () => {
    expect(DB_VERSION).toBe(4)
    const database = await getDB()
    expect(database.version).toBe(4)
    expect(database.objectStoreNames.contains('searchIndex')).toBe(true)
    const tx = database.transaction(['events', 'images'])
    expect(tx.objectStore('events').indexNames.contains('type')).toBe(true)
    expect(tx.objectStore('images').indexNames.contains('derivedVersion')).toBe(true)
    expect(tx.objectStore('images').index('hash').unique).toBe(false)
  })

  it('同一内容 hash 可重复导入并可通过 getImagesByHash 查询全部记录', async () => {
    const id1 = await db.addImage({ hash: 'same-hash', importedAt: 1, isDuplicate: 0 })
    const id2 = await db.addImage({ hash: 'same-hash', importedAt: 2, isDuplicate: 1 })
    const rows = await db.getImagesByHash('same-hash')
    expect(rows).toHaveLength(2)
    expect(rows.map((r) => r.id).sort()).toEqual([id1, id2].sort())
    expect(rows.find((r) => r.id === id2).isDuplicate).toBe(1)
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

  it('setImageTagsBatch 单事务批量增删并返回最新标签集合', async () => {
    const id1 = await db.addImage({ hash: 'b1', importedAt: 1 })
    const id2 = await db.addImage({ hash: 'b2', importedAt: 2 })
    await db.setImageTags(id1, [1])
    const changes = await db.setImageTagsBatch([id1, id2], 5, true)
    expect(changes).toHaveLength(2)
    expect(changes.find((c) => c.imageId === id1).tagIds.sort()).toEqual([1, 5])
    expect(changes.find((c) => c.imageId === id2).tagIds).toEqual([5])
    const removed = await db.setImageTagsBatch([id1, id2], 5, false)
    expect(removed).toHaveLength(2)
    expect(removed.find((c) => c.imageId === id1).tagIds).toEqual([1])
    expect(removed.find((c) => c.imageId === id2).tagIds).toEqual([])
  })

  it('softDeleteMany 与 setFavoritesWithEvents 单事务批量写入', async () => {
    const id1 = await db.addImage({ hash: 'm1', importedAt: 1, isDeleted: 0, isFavorite: 0 })
    const id2 = await db.addImage({ hash: 'm2', importedAt: 2, isDeleted: 0, isFavorite: 0 })
    const updated = await db.softDeleteMany([id1, id2], 12345)
    expect(updated).toHaveLength(2)
    expect((await db.getImage(id1)).isDeleted).toBe(1)
    expect((await db.getImage(id2)).deletedAt).toBe(12345)

    const favs = await db.setFavoritesWithEvents([id1, id2], 1, 999)
    expect(favs).toHaveLength(2)
    expect((await db.getImage(id1)).isFavorite).toBe(1)
    expect((await db.allEvents()).filter((e) => e.type === 'like')).toHaveLength(2)
    await db.setFavoritesWithEvents([id1, id2], 1, 1000)
    expect((await db.allEvents()).filter((e) => e.type === 'like')).toHaveLength(2)
  })

  it('mergeTags 迁移图片关联并删除源标签', async () => {
    const id1 = await db.addImage({ hash: 't1', importedAt: 1 })
    const id2 = await db.addImage({ hash: 't2', importedAt: 2 })
    const t1 = await db.addTag({ name: '源标签', color: '#000', category: '' })
    const t2 = await db.addTag({ name: '目标标签', color: '#fff', category: '' })
    await db.setImageTags(id1, [t1, t2])
    await db.setImageTags(id2, [t1])
    const res = await db.mergeTags(t1, t2)
    expect(res.moved).toBe(2)
    expect(await db.allTags()).toHaveLength(1)
    expect((await db.tagsOfImage(id1)).sort()).toEqual([t2])
    expect(await db.tagsOfImage(id2)).toEqual([t2])
    await expect(db.mergeTags(t2, t2)).rejects.toThrow(/自身/)
  })

  it('eventsSince 按时间窗口读取事件，deleteSetting 可移除覆盖参数', async () => {
    const id = await db.addImage({ hash: 'e1', importedAt: 1 })
    await db.addEvent({ imageId: id, type: 'view', createdAt: 100 })
    await db.addEvent({ imageId: id, type: 'view', createdAt: 300 })
    expect((await db.eventsSince(200)).map((e) => e.createdAt)).toEqual([300])
    await db.setSetting('rec.epsilon', 0.5)
    await db.deleteSetting('rec.epsilon')
    expect(await db.getSetting('rec.epsilon')).toBeUndefined()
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
