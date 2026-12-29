import { beforeEach, describe, expect, it } from 'vitest'
import { db, getDB } from '@/services/db'
import { eventRepo } from '@/repositories/eventRepo'
import {
  isVideoFeedKey,
  mediaTypeOfFeedKey,
  videoFeedKey,
  videoIdFromFeedKey,
} from '@/services/media/feedKeys'
import { listAllMedia, listFeedIds, normalizeFeedMedia } from '@/services/media/catalog'
import { recordMediaEvent } from '@/services/media/mediaEvents'
import { videoRepo } from '@/video/services/videoRepo'

const MAIN_STORES = ['images', 'tags', 'imageTags', 'events', 'settings']

async function clearMain() {
  const database = await getDB()
  const tx = database.transaction(MAIN_STORES, 'readwrite')
  for (const name of MAIN_STORES) await tx.objectStore(name).clear()
  await tx.done
}

beforeEach(async () => {
  await clearMain()
  await videoRepo.clearVideos()
})

describe('混合媒体 feed 键与目录', () => {
  it('图片保持数字键，视频使用 v:<id> 键且解析互不冲突', () => {
    expect(videoFeedKey(12)).toBe('v:12')
    expect(isVideoFeedKey('v:12')).toBe(true)
    expect(isVideoFeedKey(12)).toBe(false)
    expect(videoIdFromFeedKey('v:12')).toBe(12)
    expect(videoIdFromFeedKey(12)).toBeNull()
    expect(videoIdFromFeedKey('v:abc')).toBeNull()
    expect(mediaTypeOfFeedKey('v:12')).toBe('video')
    expect(mediaTypeOfFeedKey(12)).toBe('image')
  })

  it('目录聚合图片与视频并过滤软删除记录，normalizeFeedMedia 按类型归一', async () => {
    const imgId = await db.addImage({ hash: 'img-1', importedAt: 10, isDeleted: 0 })
    await db.addImage({ hash: 'img-deleted', importedAt: 11, isDeleted: 1 })
    const videoId = await videoRepo.addVideo({
      type: 'video',
      hash: 'vid-1',
      importedAt: 20,
      isDeleted: 0,
      originalName: 'a.mp4',
      dominantColor: '#112233',
    })
    await videoRepo.addVideo({ type: 'video', hash: 'vid-del', importedAt: 21, isDeleted: 1 })

    const all = await listAllMedia()
    expect(all).toHaveLength(2)
    const img = all.find((m) => m.mediaType === 'image')
    const video = all.find((m) => m.mediaType === 'video')
    expect(img).toMatchObject({ id: imgId, mediaId: imgId, mediaType: 'image' })
    expect(video).toMatchObject({
      id: 'v:' + videoId,
      mediaId: videoId,
      mediaType: 'video',
      originalName: 'a.mp4',
    })

    const ids = await listFeedIds()
    expect(ids).toEqual(expect.arrayContaining([imgId, 'v:' + videoId]))

    const includeDeleted = await listAllMedia({ includeDeleted: true })
    expect(includeDeleted).toHaveLength(4)

    expect(normalizeFeedMedia({ id: 3, caption: 'a' })).toMatchObject({
      id: 3,
      mediaType: 'image',
    })
    expect(normalizeFeedMedia({ id: 4, type: 'video' })).toMatchObject({
      id: 'v:4',
      mediaId: 4,
      mediaType: 'video',
    })
  })
})

describe('统一媒体事件写入', () => {
  it('视频事件写入主库 events（imageId=v:<id>）并更新视频浏览统计', async () => {
    const videoId = await videoRepo.addVideo({
      type: 'video',
      hash: 'hv',
      importedAt: 1,
      isDeleted: 0,
      viewCount: 0,
      lastViewedAt: 0,
    })
    const key = videoFeedKey(videoId)
    const createdAt = 123456
    await recordMediaEvent({
      imageId: key,
      type: 'view',
      dwellMs: 2500,
      playMs: 2500,
      progress: 0.8,
      completed: 0,
      createdAt,
    })

    const events = await eventRepo.allEvents()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      imageId: key,
      mediaType: 'video',
      type: 'view',
      playMs: 2500,
      progress: 0.8,
      createdAt,
    })
    const rec = await videoRepo.getVideo(videoId)
    expect(rec.viewCount).toBe(1)
    expect(rec.lastViewedAt).toBe(createdAt)
  })

  it('图片事件沿用原有事务口径（events + images.viewCount/lastViewedAt）', async () => {
    const imgId = await db.addImage({
      hash: 'hi',
      importedAt: 1,
      isDeleted: 0,
      viewCount: 0,
      lastViewedAt: 0,
    })
    await recordMediaEvent({ imageId: imgId, type: 'view', dwellMs: 3000, createdAt: 999 })
    const img = await db.getImage(imgId)
    expect(img.viewCount).toBe(1)
    expect(img.lastViewedAt).toBe(999)
    const events = await eventRepo.allEvents()
    expect(events[0]).toMatchObject({ imageId: imgId, type: 'view', dwellMs: 3000 })
  })
})
