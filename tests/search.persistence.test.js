import { describe, expect, it, vi } from 'vitest'
import { db, getDB } from '@/services/db'
import { rebuildIndex } from '@/services/search'

const STORES = ['images', 'tags', 'imageTags', 'events', 'settings', 'searchIndex']

async function clearAll() {
  const database = await getDB()
  const tx = database.transaction(STORES, 'readwrite')
  for (const name of STORES) await tx.objectStore(name).clear()
  await tx.done
}

describe('检索索引持久化', () => {
  it('重启（模块重载）后指纹一致时复用 searchIndex 缓存', async () => {
    await clearAll()
    const id = await db.addImage({
      hash: 'persist-1',
      originalName: '持久化.jpg',
      caption: '重启复用索引',
      isDeleted: 0,
      importedAt: 1,
    })
    await rebuildIndex()
    const cached = await (await getDB()).get('searchIndex', 'minisearch')
    expect(cached?.version).toBe(2)

    vi.resetModules()
    const search2 = await import('@/services/search')
    // 不调用 rebuildIndex/prepareIndex，直接 search 触发 ensureReady 读取持久化索引
    const ids = await search2.search({
      query: '重启复用索引',
      tagIds: [],
      tagOp: 'or',
      favoriteOnly: false,
    })
    expect(ids).toEqual([id])
  })
})
