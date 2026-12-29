import { beforeEach, describe, expect, it } from 'vitest'
import { getDB } from '@/services/db'
import { mediaRepo } from '@/repositories/mediaRepo'
import { tagRepo } from '@/repositories/tagRepo'
import { eventRepo } from '@/repositories/eventRepo'
import { settingRepo } from '@/repositories/settingRepo'
import { computeLibraryStats } from '@/services/insights'

const STORES = ['images', 'tags', 'imageTags', 'events', 'settings', 'searchIndex']

async function clearAll() {
  const database = await getDB()
  const tx = database.transaction(STORES, 'readwrite')
  for (const name of STORES) await tx.objectStore(name).clear()
  await tx.done
}

beforeEach(clearAll)

describe('仓储层', () => {
  it('按聚合读写并支持标签使用次数与数据概览聚合', async () => {
    const id1 = await mediaRepo.addImage({
      hash: 'repo-1',
      caption: '山',
      captionStatus: 'candidate',
      isDeleted: 0,
      isFavorite: 1,
      viewCount: 3,
      importedAt: 1,
    })
    const id2 = await mediaRepo.addImage({
      hash: 'repo-2',
      caption: '海',
      captionStatus: 'confirmed',
      isDeleted: 1,
      importedAt: 2,
    })
    const tag1 = await tagRepo.addTag({ name: '风景', color: '#fff', category: '' })
    const tag2 = await tagRepo.addTag({ name: '夜景', color: '#000', category: '' })
    await tagRepo.setImageTags(id1, [tag1, tag2])
    await tagRepo.setImageTags(id2, [tag1])
    await eventRepo.addEvent({ imageId: id1, type: 'view', dwellMs: 2000, createdAt: 1 })
    await settingRepo.setSetting('rec.epsilon', 0.3)

    expect(await tagRepo.countTagUsage()).toEqual({ [tag1]: 2, [tag2]: 1 })
    expect(await settingRepo.getAllSettings()).toEqual([{ key: 'rec.epsilon', value: 0.3 }])

    const { stats, tagDist } = await computeLibraryStats()
    expect(stats).toMatchObject({
      images: 1,
      tags: 2,
      events: 1,
      candidates: 1,
      views: 3,
      favorites: 1,
      usedTags: 2,
    })
    expect(tagDist[0]).toMatchObject({ id: tag1, count: 2 })
  })

  it('设置仓储删除键值后读取为空', async () => {
    await settingRepo.setSetting('k', 1)
    expect(await settingRepo.getSetting('k')).toBe(1)
    await settingRepo.deleteSetting('k')
    expect(await settingRepo.getSetting('k')).toBeUndefined()
  })
})
