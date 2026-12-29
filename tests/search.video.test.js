import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { db, getDB } from '@/services/db'
import { rebuildIndex, search, syncTagRename } from '@/services/search'
import { videoRepo } from '@/video/services/videoRepo'
import { videoFeedKey } from '@/services/media/feedKeys'
import { useVideoStore } from '@/video/stores/video'

const STORES = ['images', 'tags', 'imageTags', 'events', 'settings', 'searchIndex']
const baseFilters = { query: '', tagIds: [], tagOp: 'or', favoriteOnly: false }

async function clearAll() {
  const database = await getDB()
  const tx = database.transaction(STORES, 'readwrite')
  for (const name of STORES) await tx.objectStore(name).clear()
  await tx.done
}

beforeEach(async () => {
  setActivePinia(createPinia())
  await clearAll()
  await videoRepo.clearVideos()
})

describe('视频进入统一检索索引（M2/S4）', () => {
  it('检索命中视频文件名与共享标签，候选配文不入检索', async () => {
    const imageId = await db.addImage({
      hash: 'img-search',
      originalName: '城市夜景.jpg',
      caption: '上海外滩',
      isDeleted: 0,
      importedAt: 10,
    })
    const videoId = await videoRepo.addVideo({
      type: 'video',
      hash: 'vid-search',
      originalName: '海边旅行.mp4',
      caption: '',
      captionCandidate: '候选视频配文',
      captionStatus: 'candidate',
      isDeleted: 0,
      importedAt: 20,
    })
    const tagId = await db.addTag({ name: '旅行', color: '#fff', category: '' })
    await db.setImageTags(imageId, [tagId])
    await db.setImageTags(videoFeedKey(videoId), [tagId])
    await rebuildIndex()

    expect(await search({ ...baseFilters, query: '海边' })).toEqual([videoFeedKey(videoId)])
    expect(await search({ ...baseFilters, query: '夜景' })).toEqual([imageId])
    expect(await search({ ...baseFilters, query: '候选视频配文' })).toEqual([])
    // 共享标签命中图片与视频
    const byTag = await search({ ...baseFilters, query: '旅行' })
    expect(byTag).toEqual(expect.arrayContaining([imageId, videoFeedKey(videoId)]))
  })

  it('视频 store 保存配文/设置标签/软删除同步刷新检索索引', async () => {
    const id = await videoRepo.addVideo({
      type: 'video',
      hash: 'vid-sync',
      originalName: '山间.mp4',
      caption: '',
      captionCandidate: '候选',
      captionStatus: 'candidate',
      isDeleted: 0,
      importedAt: 20,
    })
    const key = videoFeedKey(id)
    await rebuildIndex()
    expect(await search({ ...baseFilters, query: '候选' })).toEqual([])

    const store = useVideoStore()
    await store.loadVideos()
    await store.saveCaption(id, '确认后的山间配文')
    expect(await search({ ...baseFilters, query: '确认后的山间配文' })).toEqual([key])
    expect(await search({ ...baseFilters, query: '候选' })).toEqual([])

    const tagId = await db.addTag({ name: '视频标签', color: '#fff', category: '' })
    await syncTagRename(tagId, '视频标签')
    await store.setVideoTags(id, [tagId])
    expect(await search({ ...baseFilters, query: '视频标签' })).toEqual([key])

    await store.softDelete(id)
    expect(await search({ ...baseFilters, query: '山间' })).toEqual([])
    await store.restore(id)
    expect(await search({ ...baseFilters, query: '山间' })).toEqual([key])
  })
})
