import { beforeEach, describe, expect, it } from 'vitest'
import { db, getDB } from '@/services/db'
import { rebuildIndex, search, updateIndex } from '@/services/search'

const STORES = ['images', 'tags', 'imageTags', 'events', 'settings']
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
  })
  const id2 = await db.addImage({
    hash: 's2',
    originalName: '山野.png',
    caption: '',
    captionCandidate: '神秘候选',
    isDeleted: 0,
    isFavorite: 0,
    importedAt: 200,
  })
  const id3 = await db.addImage({
    hash: 's3',
    originalName: '已删除.jpg',
    caption: '外滩',
    captionCandidate: '',
    isDeleted: 1,
    isFavorite: 0,
    importedAt: 300,
  })
  const t1 = await db.addTag({ name: '城市', color: '#fff', category: '' })
  const t2 = await db.addTag({ name: '夜晚', color: '#000', category: '' })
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

  it('标签与/或筛选、仅收藏与 importedAt 倒序', async () => {
    const { id1, id2, t1, t2 } = await seed()
    await rebuildIndex()

    expect(await search({ ...baseFilters, tagIds: [t1] })).toEqual([id2, id1])
    expect(await search({ ...baseFilters, tagIds: [t1, t2], tagOp: 'and' })).toEqual([id1])
    expect(await search({ ...baseFilters, tagIds: [t1, t2], tagOp: 'or' })).toEqual([id2, id1])
    expect(await search({ ...baseFilters, favoriteOnly: true })).toEqual([id1])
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
})
