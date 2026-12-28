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

describe('store 分段补货', () => {
  it('每看满阈值后仅重排未看余量，保留紧邻 2 张且 source 不变', async () => {
    const store = useAppStore()
    store.initialized = true
    store.feedMode = 'personal'
    const ids = Array.from({ length: 20 }, (_, i) => i + 1)
    store.images = ids.map((id) => ({ id }))
    buildFeedMock.mockResolvedValueOnce(ids)
    await store.resetFeed('personal')
    for (let i = 0; i < 12; i++) store.nextImage()
    expect(store.feed).toHaveLength(12)
    expect(store.bag.remaining()).toEqual([13, 14, 15, 16, 17, 18, 19, 20])

    buildFeedMock.mockResolvedValueOnce([20, 19, 18, 17, 16, 15])
    const applied = await store.maybeRefreshFeed()

    expect(applied).toBe(true)
    expect(buildFeedMock).toHaveBeenLastCalledWith('personal', { onlyIds: [15, 16, 17, 18, 19, 20] })
    expect(store.bag.remaining()).toEqual([13, 14, 20, 19, 18, 17, 16, 15])
    expect(store.bag.source).toEqual(ids)
  })

  it('重排构建期间用户已切图则放弃本次结果，避免旧队列覆盖新进度', async () => {
    const store = useAppStore()
    store.initialized = true
    store.feedMode = 'personal'
    store.images = Array.from({ length: 20 }, (_, i) => ({ id: i + 1 }))
    buildFeedMock.mockResolvedValueOnce(Array.from({ length: 20 }, (_, i) => i + 1))
    await store.resetFeed('personal')
    for (let i = 0; i < 12; i++) store.nextImage()

    let resolveBuild
    buildFeedMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveBuild = resolve
        }),
    )
    const pending = store.maybeRefreshFeed()
    store.nextImage() // 消费第 13 张，队列版本变化
    resolveBuild([20, 19])
    const applied = await pending

    expect(applied).toBe(false)
    expect(store.bag.remaining()).toEqual([14, 15, 16, 17, 18, 19, 20])
  })

  it('未达阈值或剩余不足时不触发重排', async () => {
    const store = useAppStore()
    store.initialized = true
    store.feedMode = 'personal'
    buildFeedMock.mockResolvedValueOnce([1, 2, 3, 4])
    await store.resetFeed('personal')
    store.nextImage()
    expect(await store.maybeRefreshFeed()).toBe(false)
    expect(buildFeedMock).toHaveBeenCalledTimes(1)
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
