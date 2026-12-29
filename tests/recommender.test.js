import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BOUNDS,
  DEFAULTS,
  ShuffleBag,
  buildFeed,
  buildLikedContent,
  buildLikedTags,
  buildProfile,
  captionTokens,
  clampSettings,
  colorSimilarity,
  colorTone,
  getFeedReason,
  invalidateSettingsCache,
  rank,
  scoreImage,
} from '@/services/recommender'

const mocks = vi.hoisted(() => ({
  images: [],
  events: [],
  imageTags: [],
  settings: [],
}))

vi.mock('@/repositories/mediaRepo', () => ({
  mediaRepo: { allImages: vi.fn(async () => mocks.images) },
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

beforeEach(() => {
  mocks.images = []
  mocks.events = []
  mocks.imageTags = []
  mocks.settings = []
  invalidateSettingsCache()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ShuffleBag', () => {
  it('ordered 模式按原顺序返回，取尽后返回 undefined', () => {
    const bag = new ShuffleBag([3, 1, 2], { ordered: true })
    expect([bag.next(), bag.next(), bag.next(), bag.next()]).toEqual([3, 1, 2, undefined])
  })

  it('random 模式一轮内不重复，取尽后自动重洗', () => {
    const ids = Array.from({ length: 20 }, (_, i) => i)
    const bag = new ShuffleBag(ids)
    const first = Array.from({ length: 20 }, () => bag.next())
    expect(new Set(first).size).toBe(20)
    expect([...first].sort((a, b) => a - b)).toEqual(ids)
    const second = Array.from({ length: 20 }, () => bag.next())
    expect(new Set(second).size).toBe(20)
  })

  it('remaining / replaceRemaining 保留 source 不变，仅替换剩余队列', () => {
    const bag = new ShuffleBag([1, 2, 3, 4], { ordered: true })
    expect(bag.next()).toBe(1)
    expect(bag.remaining()).toEqual([2, 3, 4])
    bag.replaceRemaining([4, 2])
    expect(bag.remaining()).toEqual([4, 2])
    expect(bag.next()).toBe(4)
    expect(bag.next()).toBe(2)
    expect(bag.next()).toBeUndefined()
    expect(bag.source).toEqual([1, 2, 3, 4])
  })

  it('removeDeleted 保持剩余取用顺序', () => {
    const bag = new ShuffleBag([1, 2, 3, 4], { ordered: true })
    bag.next()
    bag.removeDeleted([1, 3, 4])
    expect(bag.remaining()).toEqual([3, 4])
    expect(bag.next()).toBe(3)
    expect(bag.next()).toBe(4)
  })
})

describe('clampSettings', () => {
  it('缺省使用默认值，越界与非法值被钳制或忽略', () => {
    const cfg = clampSettings({
      epsilon: 9,
      topK: 0,
      temperature: Number.NaN,
      wAffinity: 'bad',
      halfLifeDays: -5,
    })
    expect(cfg.epsilon).toBe(BOUNDS.epsilon[1])
    expect(cfg.topK).toBe(BOUNDS.topK[0])
    expect(cfg.temperature).toBe(DEFAULTS.temperature)
    expect(cfg.wAffinity).toBe(DEFAULTS.wAffinity)
    expect(cfg.halfLifeDays).toBe(BOUNDS.halfLifeDays[0])
    expect(clampSettings()).toEqual(DEFAULTS)
  })
})

describe('画像与打分公式', () => {
  it('buildProfile 按停留时长/跳过/喜欢折算并做半衰期衰减，避免历史收藏重复计分', () => {
    const now = 1_000_000_000_000
    const day = 86400000
    const tagsByImage = new Map([
      [1, [11]],
      [2, [12]],
      [3, [13]],
      [4, [14]],
      [5, [15, 16]],
    ])
    const events = [
      { imageId: 1, type: 'view', dwellMs: 6000, createdAt: now },
      { imageId: 2, type: 'view', dwellMs: 1000, createdAt: now },
      { imageId: 3, type: 'skip', dwellMs: 500, createdAt: now },
      { imageId: 4, type: 'like', createdAt: now - 7 * day },
      { imageId: 5, type: 'favorite', createdAt: now - 7 * day },
    ]
    const images = [
      { id: 5, isFavorite: 1 }, // 已有 favorite 事件，不再走兜底
      { id: 6, isFavorite: 1 }, // 无事件的历史收藏，走兜底 +1.5 / 标签数
    ]
    tagsByImage.set(6, [17, 18])
    const profile = buildProfile(events, images, tagsByImage, now, 7)
    expect(profile.get(11)).toBeCloseTo(1.5, 6)
    expect(profile.get(12)).toBeCloseTo(0.4, 6)
    expect(profile.get(13)).toBeCloseTo(-0.6, 6)
    expect(profile.get(14)).toBeCloseTo(1, 6) // 2 * 0.5
    expect(profile.get(15)).toBeCloseTo(0.5, 6) // 2 * 0.5 / 2
    expect(profile.get(16)).toBeCloseTo(0.5, 6)
    expect(profile.get(17)).toBeCloseTo(0.75, 6)
    expect(profile.get(18)).toBeCloseTo(0.75, 6)
  })

  it('buildProfile 识别放大细看与回看上一张信号', () => {
    const now = 1_000_000_000_000
    const tagsByImage = new Map([
      [1, [11]],
      [2, [12]],
    ])
    const events = [
      { imageId: 1, type: 'view', dwellMs: 2500, zoomed: true, createdAt: now },
      { imageId: 2, type: 'revisit', dwellMs: 0, createdAt: now },
    ]
    const profile = buildProfile(events, [], tagsByImage, now, 7)
    expect(profile.get(11)).toBeCloseTo(1.25, 6) // 1 * 1.25
    expect(profile.get(12)).toBeCloseTo(0.8, 6)
  })

  it('主色/配文相似工具函数', () => {
    expect(colorSimilarity('#000000', '#000000')).toBe(1)
    expect(colorSimilarity('#000000', '#ffffff')).toBe(0)
    expect(colorSimilarity('bad', '#000000')).toBe(0)
    expect(colorTone('#000000')).toBe(0)
    expect(colorTone('#808080')).toBe(1)
    expect(colorTone('#ffffff')).toBe(2)
    expect(colorTone('bad')).toBeNull()
    expect([...captionTokens('上海 外滩')]).toEqual(expect.arrayContaining(['上海', '外滩']))
  })

  it('buildLikedTags 优先事件时间，无事件收藏回退最后浏览/导入时间，并取最近 12 张', () => {
    const now = 2_000_000_000_000
    const tagsByImage = new Map([
      [1, ['a', 'b']],
      [2, ['b']],
      [3, ['c']],
    ])
    const events = [{ imageId: 1, type: 'like', createdAt: now }]
    const images = [
      { id: 1, isFavorite: 1, lastViewedAt: now - 10 },
      { id: 2, isFavorite: 1, lastViewedAt: now - 1 },
      { id: 3, isFavorite: 1, importedAt: now - 20 },
    ]
    const counts = buildLikedTags(events, images, tagsByImage, 12)
    expect(counts.get('a')).toBe(1)
    expect(counts.get('b')).toBe(2)
    expect(counts.get('c')).toBe(1)
  })

  it('scoreImage 组合亲和度、内容相似、新鲜度与近期浏览惩罚', () => {
    const now = 3_000_000_000_000
    const tagsByImage = new Map([[1, [11, 12]]])
    const profile = new Map([
      [11, 2],
      [12, 0],
    ])
    const likedTags = new Map([[11, 1]])
    const cfg = { ...DEFAULTS }
    const fresh = scoreImage({ id: 1, importedAt: now, viewCount: 0 }, { profile, likedTags, tagsByImage }, cfg, now)
    expect(fresh).toBeCloseTo(Math.SQRT2 + 0.6 / Math.SQRT2 + 0.4, 6)

    const penalized = scoreImage(
      { id: 1, importedAt: now, viewCount: 20, lastViewedAt: now },
      { profile, likedTags, tagsByImage },
      cfg,
      now,
    )
    expect(penalized).toBeCloseTo(fresh - 0.8, 6)

    // 刚看过一次（viewCount=1）时仍有 recentBase=0.25 的保底降权
    const once = scoreImage(
      { id: 1, importedAt: now, viewCount: 1, lastViewedAt: now },
      { profile, likedTags, tagsByImage },
      cfg,
      now,
    )
    expect(once).toBeCloseTo(fresh - 0.8 * 0.25, 6)
  })

  it('scoreImage 计入主色与已确认配文相似度（弱/无标签图片也能获得信号）', () => {
    const now = 3_000_000_000_000
    const tagsByImage = new Map([[9, []]])
    const cfg = { ...DEFAULTS, wAffinity: 0, wContent: 0, wFreshness: 0, wRecent: 0 }
    const base = scoreImage(
      { id: 9, importedAt: now, dominantColor: '#ff0000', caption: '海边日落' },
      { profile: new Map(), likedTags: new Map(), tagsByImage },
      cfg,
      now,
    )
    expect(base).toBe(0)
    const withContent = scoreImage(
      { id: 9, importedAt: now, dominantColor: '#ff0000', caption: '海边日落' },
      {
        profile: new Map(),
        likedTags: new Map(),
        tagsByImage,
        likedColors: ['#ff0000'],
        likedTokens: new Set(['海边', '日落']),
      },
      cfg,
      now,
    )
    // “海边日落”切出 3 个 bigram（海边/边日/日落），命中 2 个
    expect(withContent).toBeCloseTo(DEFAULTS.wColor + DEFAULTS.wCaption * (2 / 3), 6)
  })

  it('buildLikedContent 只使用近期喜欢图片的主色与已确认配文，忽略候选配文', () => {
    const now = 2_000_000_000_000
    const images = [
      {
        id: 1,
        isFavorite: 1,
        lastViewedAt: now,
        dominantColor: '#112233',
        caption: '山间清晨',
        captionCandidate: '候选词',
      },
      { id: 2, isFavorite: 1, lastViewedAt: now - 10, dominantColor: 'bad', caption: '' },
    ]
    const content = buildLikedContent([], images, 12)
    expect(content.likedColors).toEqual(['#112233'])
    expect(content.likedTokens.has('山间')).toBe(true)
    expect(content.likedTokens.has('候选词')).toBe(false)
  })
})

describe('rank 排序与多样性', () => {
  const tagsOf = (pairs) => {
    const map = new Map()
    for (const [id, tags] of Object.entries(pairs)) map.set(Number(id), tags)
    return map
  }

  it('无探索时按分数从高到低输出且不重复', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const scored = [1, 2, 3, 4, 5].map((id) => ({ id, score: 6 - id }))
    const tagsByImage = tagsOf({ 1: [1], 2: [2], 3: [3], 4: [4], 5: [5] })
    const order = rank(scored, tagsByImage, clampSettings({ epsilon: 0, temperature: 0.05, topK: 8 }))
    expect(order).toEqual([1, 2, 3, 4, 5])
  })

  it('连续同标签约束避免连续 3 张以上同标签（有替代候选时）', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const scored = [
      { id: 1, score: 10 },
      { id: 2, score: 9 },
      { id: 3, score: 8 },
      { id: 4, score: 7 },
      { id: 5, score: 6 },
      { id: 6, score: 5 },
      { id: 7, score: 4 },
      { id: 8, score: 3 },
      { id: 9, score: 2 },
      { id: 10, score: 1 },
    ]
    const tagsByImage = tagsOf({
      1: [1],
      2: [1],
      3: [1],
      4: [1],
      5: [1],
      6: [1],
      7: [2],
      8: [2],
      9: [2],
      10: [2],
    })
    const order = rank(
      scored,
      tagsByImage,
      clampSettings({ epsilon: 0, temperature: 0.05, topK: 10, maxConsecutiveTag: 2 }),
    )
    expect(new Set(order).size).toBe(10)
    let run = 1
    for (let i = 1; i < order.length; i++) {
      run = tagsByImage.get(order[i]).includes(1) && tagsByImage.get(order[i - 1]).includes(1) ? run + 1 : 1
      expect(run).toBeLessThanOrEqual(2)
    }
  })

  it('所有候选共享标签导致过滤为空时回退原池，不丢图', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const scored = [1, 2, 3, 4, 5].map((id) => ({ id, score: id }))
    const tagsByImage = tagsOf({ 1: [7], 2: [7], 3: [7], 4: [7], 5: [7] })
    const order = rank(scored, tagsByImage, clampSettings({ epsilon: 0, maxConsecutiveTag: 2 }))
    expect([...order].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5])
  })

  it('探索模式也返回完整且不重复的队列', () => {
    const scored = Array.from({ length: 60 }, (_, i) => ({ id: i + 1, score: Math.sin(i) }))
    const tagsByImage = new Map(scored.map((it) => [it.id, [it.id % 5]]))
    const order = rank(scored, tagsByImage, clampSettings({ epsilon: 1, topK: 8 }))
    expect(order).toHaveLength(60)
    expect(new Set(order).size).toBe(60)
  })

  it('明暗色调约束避免连续过多同亮度图片（视觉节奏混排）', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const scored = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, score: 10 - i }))
    const tagsByImage = new Map(scored.map((it) => [it.id, [it.id]]))
    const colorsByImage = new Map([
      [1, '#000000'],
      [2, '#111111'],
      [3, '#222222'],
      [4, '#ffffff'],
      [5, '#eeeeee'],
      [6, '#dddddd'],
      [7, '#808080'],
      [8, '#777777'],
    ])
    const order = rank(
      scored,
      tagsByImage,
      clampSettings({ epsilon: 0, temperature: 0.05, topK: 10, maxConsecutiveTone: 2 }),
      colorsByImage,
    )
    expect(new Set(order).size).toBe(8)
    let run = 1
    for (let i = 1; i < order.length; i++) {
      run = colorTone(colorsByImage.get(order[i])) === colorTone(colorsByImage.get(order[i - 1])) ? run + 1 : 1
      expect(run).toBeLessThanOrEqual(2)
    }
  })

  it('3000 张规模下 rank 不出现 O(N² log N) 退化', () => {
    const n = 3000
    const scored = Array.from({ length: n }, (_, i) => ({ id: i + 1, score: Math.cos(i) * 5 }))
    const tagsByImage = new Map(scored.map((it) => [it.id, [it.id % 30, (it.id * 7) % 41]]))
    const start = performance.now()
    const order = rank(scored, tagsByImage, clampSettings({ epsilon: 0.2, topK: 8 }))
    const elapsed = performance.now() - start
    expect(order).toHaveLength(n)
    expect(new Set(order).size).toBe(n)
    // 仅拦截复杂度退化：旧实现全量排序约数百毫秒以上，新实现通常为数十毫秒内
    expect(elapsed).toBeLessThan(500)
  })
})

describe('buildFeed', () => {
  beforeEach(() => {
    mocks.images = [
      { id: 1, isDeleted: 0, importedAt: 100, viewCount: 0 },
      { id: 2, isDeleted: 0, importedAt: 90, viewCount: 0 },
      { id: 3, isDeleted: 0, importedAt: 80, viewCount: 0 },
      { id: 4, isDeleted: 1, importedAt: 70, viewCount: 0 },
    ]
    mocks.imageTags = [
      { imageId: 1, tagId: 1 },
      { imageId: 2, tagId: 1 },
      { imageId: 3, tagId: 2 },
    ]
  })

  it('onlyIds 仅重排指定剩余候选，且过滤软删除图片', async () => {
    const order = await buildFeed('personal', { onlyIds: [2, 3, 4] })
    expect([...order].sort((a, b) => a - b)).toEqual([2, 3])
  })

  it('excludeIds 与随机模式过滤软删除图片', async () => {
    const random = await buildFeed('random', { excludeIds: [1] })
    expect([...random].sort((a, b) => a - b)).toEqual([2, 3])
    const personal = await buildFeed('personal', { excludeIds: [1, 4] })
    expect([...personal].sort((a, b) => a - b)).toEqual([2, 3])
  })

  it('回收站图片的事件不参与画像与排序，并输出轻量推荐理由', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const now = Date.now()
    mocks.images = [
      { id: 2, isDeleted: 0, importedAt: 100, viewCount: 0 },
      { id: 1, isDeleted: 0, importedAt: 100, viewCount: 0 },
      { id: 3, isDeleted: 1, importedAt: 100, viewCount: 0, isFavorite: 1 },
    ]
    mocks.imageTags = [
      { imageId: 1, tagId: 1 },
      { imageId: 2, tagId: 2 },
      { imageId: 3, tagId: 1 },
    ]
    mocks.events = [{ imageId: 3, type: 'like', createdAt: now }]
    const order = await buildFeed('personal', {
      settings: {
        epsilon: 0,
        wFreshness: 0,
        wRecent: 0,
        wContent: 0,
        wColor: 0,
        wCaption: 0,
        wAffinity: 1,
      },
      onlyIds: [1, 2],
    })
    // 已删除图片的 like 事件不应让 tag1 获得亲和度，两图同分按原顺序输出
    expect(order).toEqual([2, 1])
    expect(typeof getFeedReason(1)).toBe('string')
    expect(getFeedReason(1).length).toBeGreaterThan(0)
  })
})
