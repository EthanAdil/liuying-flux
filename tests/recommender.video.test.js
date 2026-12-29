import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  images: [],
  videos: [],
  events: [],
  imageTags: [],
  settings: [],
}))

vi.mock('@/repositories/mediaRepo', () => ({
  mediaRepo: { allImages: vi.fn(async () => mocks.images) },
}))

vi.mock('@/video/services/videoRepo', () => ({
  videoRepo: { allVideos: vi.fn(async () => mocks.videos) },
}))

vi.mock('@/repositories/eventRepo', () => ({
  eventRepo: { allEvents: vi.fn(async () => mocks.events) },
}))

vi.mock('@/repositories/tagRepo', () => ({
  tagRepo: {
    allTags: vi.fn(async () => []),
    allImageTags: vi.fn(async () => mocks.imageTags),
  },
}))

vi.mock('@/repositories/settingRepo', () => ({
  settingRepo: {
    getAllSettings: vi.fn(async () => mocks.settings),
    setSetting: vi.fn(async () => undefined),
    deleteSetting: vi.fn(async () => undefined),
  },
}))

import {
  DEFAULTS,
  buildFeed,
  buildProfile,
  clampSettings,
  computeVideoEngagement,
  getFeedReason,
  invalidateSettingsCache,
  rank,
  scoreImage,
} from '@/services/recommender'

beforeEach(() => {
  mocks.images = []
  mocks.videos = []
  mocks.events = []
  mocks.imageTags = []
  mocks.settings = []
  invalidateSettingsCache()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('视频播放信号与共享画像', () => {
  it('buildProfile：视频完播获得额外正向权重、部分播放按进度加成、开头快滑额外负向', () => {
    const now = 1_000_000_000_000
    const tagsByImage = new Map([
      ['v:1', [11]],
      ['v:2', [12]],
      ['v:3', [13]],
    ])
    const events = [
      {
        imageId: 'v:1',
        mediaType: 'video',
        type: 'view',
        dwellMs: 3000,
        playMs: 3000,
        progress: 0.6,
        completed: 0,
        createdAt: now,
      },
      {
        imageId: 'v:2',
        mediaType: 'video',
        type: 'view',
        dwellMs: 3000,
        playMs: 3000,
        progress: 1,
        completed: 1,
        createdAt: now,
      },
      {
        imageId: 'v:3',
        mediaType: 'video',
        type: 'skip',
        dwellMs: 0,
        playMs: 0,
        progress: 0,
        completed: 0,
        createdAt: now,
      },
    ]
    const profile = buildProfile(events, [], tagsByImage, now, 7, DEFAULTS)
    // 基础停留 3000ms → 1；部分播放 progress=0.6 → ×(1 + 0.6 * 0.6 * 0.5)
    expect(profile.get(11)).toBeCloseTo(1.18, 6)
    // 完播 progress=1 → ×(1 + 0.6)
    expect(profile.get(12)).toBeCloseTo(1.6, 6)
    // skip 基础 -0.6，开头快滑额外 -0.3
    expect(profile.get(13)).toBeCloseTo(-0.9, 6)

    // 权重设为 0 时与普通事件口径一致（关闭视频信号）
    const off = buildProfile(events, [], tagsByImage, now, 7, {
      wVideoComplete: 0,
      wVideoQuickSkip: 0,
    })
    expect(off.get(12)).toBeCloseTo(1, 6)
    expect(off.get(13)).toBeCloseTo(-0.6, 6)
  })

  it('computeVideoEngagement：按播放进度/完播计算近期视频完成度，无视频事件返回 null', () => {
    const now = 2_000_000_000_000
    expect(computeVideoEngagement([], now, 7)).toBeNull()
    expect(
      computeVideoEngagement([{ imageId: 1, type: 'view', dwellMs: 3000, createdAt: now }], now, 7),
    ).toBeNull()
    const events = [
      { imageId: 'v:1', mediaType: 'video', type: 'view', progress: 1, completed: 1, createdAt: now },
      { imageId: 'v:2', mediaType: 'video', type: 'view', progress: 0.4, completed: 0, createdAt: now },
      { imageId: 'v:3', mediaType: 'video', type: 'skip', progress: 0, completed: 0, createdAt: now },
    ]
    expect(computeVideoEngagement(events, now, 7)).toBeCloseTo((1 + 0.4 + 0) / 3, 6)
  })

  it('scoreImage：视频偏好项仅作用于视频候选，图片评分保持旧口径', () => {
    const now = 3_000_000_000_000
    const baseCfg = {
      ...DEFAULTS,
      wAffinity: 0,
      wContent: 0,
      wColor: 0,
      wCaption: 0,
      wFreshness: 0,
      wRecent: 0,
    }
    const ctx = {
      profile: new Map(),
      likedTags: new Map(),
      tagsByImage: new Map(),
      videoEngagement: 0.9,
    }
    const video = { id: 'v:1', mediaType: 'video', importedAt: now }
    const image = { id: 1, mediaType: 'image', importedAt: now }
    expect(scoreImage(video, ctx, baseCfg, now)).toBeCloseTo(
      DEFAULTS.wVideoEngagement * (0.9 - 0.5),
      6,
    )
    expect(scoreImage(image, ctx, baseCfg, now)).toBe(0)
    expect(scoreImage(video, { ...ctx, videoEngagement: null }, baseCfg, now)).toBe(0)
    expect(scoreImage(video, ctx, { ...baseCfg, wVideoEngagement: 0 }, now)).toBe(0)
  })

  it('rank：混合候选按连续视频上限约束节奏，有图片候选时避免连续视频超限', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const scored = [
      { id: 1, score: 10, mediaType: 'video' },
      { id: 2, score: 9, mediaType: 'video' },
      { id: 3, score: 8, mediaType: 'video' },
      { id: 4, score: 7, mediaType: 'image' },
      { id: 5, score: 6, mediaType: 'image' },
      { id: 6, score: 5, mediaType: 'image' },
    ]
    const tagsByImage = new Map(scored.map((it) => [it.id, [it.id]]))
    const cfg = clampSettings({
      epsilon: 0,
      temperature: 0.05,
      topK: 6,
      maxConsecutiveTag: 5,
      maxConsecutiveVideo: 1,
    })
    const order = rank(scored, tagsByImage, cfg)
    expect(new Set(order).size).toBe(6)
    const typeOf = (id) => scored.find((it) => it.id === id).mediaType
    for (let i = 1; i < order.length; i++) {
      expect(typeOf(order[i]) === 'video' && typeOf(order[i - 1]) === 'video').toBe(false)
    }
  })
})

describe('buildFeed 混合媒体', () => {
  it('同时包含图片与视频候选，支持视频键 onlyIds 与推荐理由', async () => {
    const now = Date.now()
    mocks.images = [
      { id: 1, isDeleted: 0, importedAt: 100, viewCount: 0, dominantColor: '#ffffff' },
    ]
    mocks.videos = [
      {
        id: 10,
        type: 'video',
        hash: 'hv',
        isDeleted: 0,
        importedAt: 100,
        viewCount: 0,
        originalName: 'v.mp4',
        dominantColor: '#000000',
      },
    ]
    mocks.imageTags = [
      { imageId: 1, tagId: 1 },
      { imageId: 'v:10', tagId: 1 },
    ]
    mocks.events = [{ imageId: 'v:10', mediaType: 'video', type: 'like', createdAt: now }]

    const order = await buildFeed('personal', {
      settings: {
        epsilon: 0,
        wFreshness: 0,
        wRecent: 0,
        wColor: 0,
        wCaption: 0,
        wContent: 0,
        wAffinity: 1,
        wVideoEngagement: 0,
      },
    })
    expect(order).toHaveLength(2)
    expect(order).toEqual(expect.arrayContaining([1, 'v:10']))
    expect(typeof getFeedReason('v:10')).toBe('string')
    expect(getFeedReason('v:10').length).toBeGreaterThan(0)

    const only = await buildFeed('personal', { onlyIds: ['v:10'] })
    expect(only).toEqual(['v:10'])
  })

  it('视频完播事件提升视频候选分数，频繁快划时降低视频候选排序', async () => {
    const now = Date.now()
    mocks.images = [{ id: 1, isDeleted: 0, importedAt: 100, viewCount: 0 }]
    mocks.videos = [
      { id: 10, type: 'video', isDeleted: 0, importedAt: 100, viewCount: 0, originalName: 'v.mp4' },
    ]
    const settings = {
      epsilon: 0,
      temperature: 0.05,
      topK: 2,
      wFreshness: 0,
      wRecent: 0,
      wColor: 0,
      wCaption: 0,
      wAffinity: 0,
      wContent: 0,
      wVideoEngagement: 1,
    }
    vi.spyOn(Math, 'random').mockReturnValue(0)

    mocks.events = [
      {
        imageId: 'v:10',
        mediaType: 'video',
        type: 'view',
        dwellMs: 4000,
        playMs: 4000,
        progress: 1,
        completed: 1,
        createdAt: now,
      },
    ]
    const preferred = await buildFeed('personal', { settings })
    expect(preferred[0]).toBe('v:10')

    mocks.events = [
      {
        imageId: 'v:10',
        mediaType: 'video',
        type: 'skip',
        dwellMs: 200,
        playMs: 200,
        progress: 0,
        completed: 0,
        createdAt: now,
      },
    ]
    const avoided = await buildFeed('personal', { settings })
    expect(avoided[0]).toBe(1)
  })
})
