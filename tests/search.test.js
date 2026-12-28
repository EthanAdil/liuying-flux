import { beforeEach, describe, expect, it } from 'vitest'
import { db, getDB } from '@/services/db'
import {
  prepareIndex,
  rebuildIndex,
  search,
  syncTagDeleted,
  syncTagMerged,
  syncTagRename,
  updateImageTags,
  updateIndex,
} from '@/services/search'

const STORES = ['images', 'tags', 'imageTags', 'events', 'settings', 'searchIndex']
const baseFilters = { query: '', tagIds: [], tagOp: 'or', favoriteOnly: false }

async function clearAll() {
  const database = await getDB()
  const tx = database.transaction(STORES, 'readwrite')
  for (const name of STORES) await tx.objectStore(name).clear()
  await tx.done
}

async function seed() {
  const id1 = await db.addImage({
    hash: 's1',
    originalName: '城市夜景.jpg',
    caption: '上海外滩的夜晚',
    captionCandidate: '',
    isDeleted: 0,
    isFavorite: 1,
    importedAt: 100,
    takenAt: 500,
    sourceUrl: 'https://example.com/photos/1',
  })
  const id2 = await db.addImage({
    hash: 's2',
    originalName: '山野.png',
    caption: '',
    captionCandidate: '神秘候选',
    isDeleted: 0,
    isFavorite: 0,
    importedAt: 200,
    takenAt: 100,
    sourceUrl: '',
  })
  const id3 = await db.addImage({
    hash: 's3',
    originalName: '已删除.jpg',
    caption: '外滩',
    captionCandidate: '',
    isDeleted: 1,
    isFavorite: 0,
    importedAt: 300,
    takenAt: 300,
    sourceUrl: 'https://example.com/deleted',
  })
  const t1 = await db.addTag({ name: '苹果', color: '#fff', category: '' })
  const t2 = await db.addTag({ name: '香蕉', color: '#000', category: '' })
  await db.setImageTags(id1, [t1, t2])
  await db.setImageTags(id2, [t1])
  await db.setImageTags(id3, [t1, t2])
  return { id1, id2, id3, t1, t2 }
}

beforeEach(async () => {
  await clearAll()
  await rebuildIndex()
})

describe('检索基线', () => {
  it('关键词命中配文与文件名（中文 bigram），候选配文与软删除不入结果', async () => {
    const { id1, id2 } = await seed()
    await rebuildIndex()

    expect(await search({ ...baseFilters, query: '外滩' })).toEqual([id1])
    expect(await search({ ...baseFilters, query: '夜景' })).toEqual([id1])
    expect(await search({ ...baseFilters, query: '山野' })).toEqual([id2])
    expect(await search({ ...baseFilters, query: '神秘候选' })).toEqual([])
  })

  it('标签名进入全文索引，且随标签改名/删除/合并同步', async () => {
    const { id1, id2, t1, t2 } = await seed()
    await rebuildIndex()

    const byTagName = (await search({ ...baseFilters, query: '苹果' })).sort((a, b) => a - b)
    expect(byTagName).toEqual([id1, id2])

    await db.putTag({ id: t1, name: '葡萄', color: '#fff', category: '' })
    await syncTagRename(t1, '葡萄')
    expect(await search({ ...baseFilters, query: '苹果' })).toEqual([])
    expect((await search({ ...baseFilters, query: '葡萄' })).sort((a, b) => a - b)).toEqual([
      id1,
      id2,
    ])

    await db.mergeTags(t1, t2)
    await syncTagMerged(t1, t2)
    expect(await search({ ...baseFilters, query: '葡萄' })).toEqual([])
    expect((await search({ ...baseFilters, query: '香蕉' })).sort((a, b) => a - b)).toEqual([
      id1,
      id2,
    ])

    await db.deleteTag(t2)
    await syncTagDeleted(t2)
    expect(await search({ ...baseFilters, query: '香蕉' })).toEqual([])
  })

  it('标签与/或筛选、仅收藏与显式排序', async () => {
    const { id1, id2, t1, t2 } = await seed()
    await rebuildIndex()

    expect(await search({ ...baseFilters, tagIds: [t1] })).toEqual([id2, id1])
    expect(await search({ ...baseFilters, tagIds: [t1, t2], tagOp: 'and' })).toEqual([id1])
    expect(await search({ ...baseFilters, tagIds: [t1, t2], tagOp: 'or' })).toEqual([id2, id1])
    expect(await search({ ...baseFilters, favoriteOnly: true })).toEqual([id1])

    expect(await search({ ...baseFilters, sort: 'oldest' })).toEqual([id1, id2])
    expect(await search({ ...baseFilters, sort: 'takenAt' })).toEqual([id1, id2])
    expect(await search({ ...baseFilters, sort: 'relevance' })).toEqual([id2, id1])
  })

  it('时间范围与来源链接筛选', async () => {
    const { id1, id2 } = await seed()
    await rebuildIndex()

    expect(await search({ ...baseFilters, dateFrom: 150 })).toEqual([id2])
    expect(await search({ ...baseFilters, dateTo: 150 })).toEqual([id1])
    expect(await search({ ...baseFilters, dateFrom: 50, dateTo: 250 })).toEqual([id2, id1])
    expect(await search({ ...baseFilters, source: 'example.com' })).toEqual([id1])
  })

  it('软删除/恢复时 updateIndex 同步移除或恢复索引', async () => {
    const { id1 } = await seed()
    await rebuildIndex()
    expect(await search({ ...baseFilters, query: '外滩' })).toEqual([id1])

    const img = await db.getImage(id1)
    await db.putImage({ ...img, isDeleted: 1 })
    await updateIndex({ ...img, isDeleted: 1 })
    expect(await search({ ...baseFilters, query: '外滩' })).toEqual([])

    await db.putImage({ ...img, isDeleted: 0 })
    await updateIndex({ ...img, isDeleted: 0 })
    expect(await search({ ...baseFilters, query: '外滩' })).toEqual([id1])
  })

  it('索引增量更新标签集合并持久化索引缓存', async () => {
    const { id1, id2, t2 } = await seed()
    await rebuildIndex()
    await updateImageTags(id1, [t2])
    // id2 仍保留 苹果，id1 改为仅 香蕉
    expect(await search({ ...baseFilters, query: '苹果' })).toEqual([id2])
    expect(await search({ ...baseFilters, query: '香蕉' })).toEqual([id1])

    const cached = await (await getDB()).get('searchIndex', 'minisearch')
    expect(cached?.version).toBe(2)
    expect(cached?.json).toContain('tagNames')
    await prepareIndex()
  })
})
