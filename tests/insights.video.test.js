import { beforeEach, describe, expect, it } from 'vitest'
import { db, getDB } from '@/services/db'
import { computeBrowseInsights } from '@/services/insights'
import { videoFeedKey } from '@/services/media/feedKeys'
import { videoRepo } from '@/video/services/videoRepo'

const STORES = ['images', 'tags', 'imageTags', 'events', 'settings', 'searchIndex']

async function clearAll() {
  const database = await getDB()
  const tx = database.transaction(STORES, 'readwrite')
  for (const name of STORES) await tx.objectStore(name).clear()
  await tx.done
}

beforeEach(async () => {
  await clearAll()
  await videoRepo.clearVideos()
})

describe('浏览体感指标（含视频反馈）', () => {
  it('统计视频播放数、完播率与平均播放时长，排除回收站视频事件', async () => {
    const now = 10_000_000_000
    const liveId = await videoRepo.addVideo({
      type: 'video',
      hash: 'v1',
      importedAt: 1,
      isDeleted: 0,
    })
    const deletedId = await videoRepo.addVideo({
      type: 'video',
      hash: 'v2',
      importedAt: 2,
      isDeleted: 1,
    })
    const liveKey = videoFeedKey(liveId)
    const deletedKey = videoFeedKey(deletedId)
    const imageId = await db.addImage({ hash: 'i1', importedAt: 1, isDeleted: 0 })

    const events = [
      {
        imageId: liveKey,
        mediaType: 'video',
        type: 'view',
        dwellMs: 3000,
        playMs: 3000,
        progress: 1,
        completed: 1,
        createdAt: now - 3000,
      },
      {
        imageId: liveKey,
        mediaType: 'video',
        type: 'skip',
        dwellMs: 200,
        playMs: 200,
        progress: 0.02,
        completed: 0,
        createdAt: now - 2000,
      },
      {
        imageId: deletedKey,
        mediaType: 'video',
        type: 'view',
        dwellMs: 5000,
        playMs: 5000,
        progress: 1,
        completed: 1,
        createdAt: now - 1000,
      },
      { imageId, type: 'view', dwellMs: 2500, createdAt: now - 500 },
    ]
    for (const ev of events) await db.addEvent(ev)

    const result = await computeBrowseInsights({ days: 7, now })
    // 有效样本：视频 2 条 + 图片 1 条（回收站视频事件被排除）
    expect(result.sampleSize).toBe(3)
    expect(result.videoPlays).toBe(2)
    expect(result.videoCompletes).toBe(1)
    expect(result.videoCompleteRate).toBeCloseTo(0.5, 6)
    expect(result.avgVideoPlayMs).toBeCloseTo(1600, 6)
    expect(result.views).toBe(2)
    expect(result.skips).toBe(1)
  })
})
