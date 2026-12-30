import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const buildFeedMock = vi.hoisted(() => vi.fn())

vi.mock('@/services/recommender', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, buildFeed: buildFeedMock }
})

vi.mock('@/services/db', () => ({
  EVENT_RETENTION_DAYS: 180,
  db: {
    allImages: vi.fn(async () => []),
    allTags: vi.fn(async () => []),
    getSetting: vi.fn(async () => 0),
    setSetting: vi.fn(async () => undefined),
    pruneOldViewEvents: vi.fn(async () => 0),
    recordViewEvent: vi.fn(async () => undefined),
  },
}))

import { useAppStore } from '@/stores/app'

beforeEach(() => {
  setActivePinia(createPinia())
  buildFeedMock.mockReset()
})

describe('store 队列顺序固定', () => {
  it('生成队列后连续浏览不重排，上下滑动顺序保持不变', async () => {
    const store = useAppStore()
    store.initialized = true
    store.feedMode = 'personal'
    const ids = Array.from({ length: 20 }, (_, i) => i + 1)
    store.images = ids.map((id) => ({ id }))
    buildFeedMock.mockResolvedValueOnce(ids)
    await store.resetFeed('personal')
    for (let i = 0; i < 15; i++) store.nextImage()
    expect(store.feed).toEqual(ids.slice(0, 15))
    expect(store.bag.remaining()).toEqual(ids.slice(15))

    // 浏览事件不再触发自动重排
    await store.recordEvent({ imageId: 1, type: 'view', dwellMs: 4000 })
    expect(await store.maybeRefreshFeed()).toBe(false)
    expect(buildFeedMock).toHaveBeenCalledTimes(1)
    expect(store.bag.source).toEqual(ids)
    expect(store.bag.remaining()).toEqual(ids.slice(15))
  })

  it('仅在重新 resetFeed（刷新 / 切模式 / 取尽重洗）时按最新反馈重算顺序', async () => {
    const store = useAppStore()
    store.initialized = true
    store.feedMode = 'personal'
    store.images = Array.from({ length: 4 }, (_, i) => ({ id: i + 1 }))
    buildFeedMock.mockResolvedValueOnce([1, 2, 3, 4])
    await store.resetFeed('personal')
    expect([store.nextImage(), store.nextImage()]).toEqual([1, 2])

    buildFeedMock.mockResolvedValueOnce([4, 3, 2, 1])
    await store.resetFeed('personal')
    expect(store.feed).toEqual([])
    expect(Array.from({ length: 4 }, () => store.nextImage())).toEqual([4, 3, 2, 1])
  })

  it('检索结果进入刷图时过滤失效 ID，并回退到相邻有效图片', () => {
    const store = useAppStore()
    store.images = [{ id: 1 }, { id: 2 }]
    store.pendingFeed = { ids: [99, 1, 2], startIndex: 0 }
    const first = store.consumePendingFeed()
    expect(first).toBe(1)
    expect(store.feed).toEqual([1])
    expect(store.bag.remaining()).toEqual([2])

    store.pendingFeed = { ids: [99, 98], startIndex: 0 }
    expect(store.consumePendingFeed()).toBeNull()
  })
})
