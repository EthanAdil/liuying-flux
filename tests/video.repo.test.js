import { beforeEach, describe, expect, it } from 'vitest'
import { db, DB_NAME, DB_VERSION } from '@/services/db'
import { VIDEO_DB_NAME, VIDEO_STORE } from '@/video/constants'
import { getVideoDB } from '@/video/services/videoDb'
import { videoRepo } from '@/video/services/videoRepo'

beforeEach(async () => {
  await videoRepo.clearVideos()
})

describe('视频独立仓储（dilidili-videos）', () => {
  it('使用独立数据库与表，不改变主库版本和图片数据', async () => {
    expect(VIDEO_DB_NAME).not.toBe(DB_NAME)
    expect(DB_VERSION).toBe(4)
    const videoDb = await getVideoDB()
    expect(videoDb.name).toBe(VIDEO_DB_NAME)
    expect(videoDb.objectStoreNames.contains(VIDEO_STORE)).toBe(true)
    expect(videoDb.objectStoreNames.contains('images')).toBe(false)
    const mainDb = await db.getImagesByHash('shared-hash')
    expect(mainDb).toEqual([])
  })

  it('支持新增、按 id/hash 查询、更新、删除与清空', async () => {
    const id1 = await videoRepo.addVideo({
      type: 'video',
      hash: 'h-video-1',
      originalName: 'a.mp4',
      importedAt: 100,
      isDeleted: 0,
      isFavorite: 0,
    })
    const id2 = await videoRepo.addVideo({
      type: 'video',
      hash: 'h-video-1',
      originalName: 'a-copy.mp4',
      importedAt: 200,
      isDeleted: 0,
      isFavorite: 0,
      isDuplicate: 1,
    })

    expect(await videoRepo.allVideos()).toHaveLength(2)
    const loaded = await videoRepo.getVideo(id1)
    expect(loaded).toMatchObject({ id: id1, type: 'video', originalName: 'a.mp4' })
    const byHash = await videoRepo.getVideosByHash('h-video-1')
    expect(byHash.map((r) => r.id).sort()).toEqual([id1, id2].sort())

    await videoRepo.putVideo({ ...loaded, isFavorite: 1, caption: '测试配文' })
    expect(await videoRepo.getVideo(id1)).toMatchObject({ isFavorite: 1, caption: '测试配文' })

    await videoRepo.deleteVideo(id2)
    expect(await videoRepo.getVideo(id2)).toBeUndefined()
    expect(await videoRepo.allVideos()).toHaveLength(1)

    await videoRepo.clearVideos()
    expect(await videoRepo.allVideos()).toEqual([])
  })

  it('与主库图片表完全隔离：相同 hash 互不可见', async () => {
    const hash = 'isolated-same-hash'
    const mainId = await db.addImage({ hash, importedAt: 1, isDeleted: 0 })
    const videoId = await videoRepo.addVideo({
      type: 'video',
      hash,
      importedAt: 1,
      isDeleted: 0,
      originalName: 'v.mp4',
    })

    const images = await db.getImagesByHash(hash)
    const videos = await videoRepo.getVideosByHash(hash)
    expect(images.map((r) => r.id)).toEqual([mainId])
    expect(videos.map((r) => r.id)).toEqual([videoId])
    expect(images.every((r) => !r.type)).toBe(true)
    expect(videos.every((r) => r.type === 'video')).toBe(true)
  })
})
