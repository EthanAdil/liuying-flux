import { describe, expect, it } from 'vitest'
import {
  BOUNDS,
  DEFAULTS,
  DIVERSITY_CONSTRAINTS,
  PARAM_DEFS,
  PARAM_UI_GROUPS,
  SCORE_FEATURES,
  clampSettings,
  diversityViolationCode,
  explainScore,
  formatParamValue,
  scoreImage,
} from '@/services/recommender'
import { PARAM_DEFS as REGISTRY_DEFS } from '@/services/recommendation/paramRegistry'

describe('推荐参数与特征注册化', () => {
  it('DEFAULTS / BOUNDS 由参数注册表统一生成，设置页分组覆盖全部参数', () => {
    expect(PARAM_DEFS).toBe(REGISTRY_DEFS)
    expect(Object.keys(DEFAULTS).sort()).toEqual(PARAM_DEFS.map((d) => d.key).sort())
    for (const def of PARAM_DEFS) {
      expect(DEFAULTS[def.key]).toBe(def.default)
      expect(BOUNDS[def.key]).toEqual([def.min, def.max])
    }
    const grouped = [...PARAM_UI_GROUPS.basic, ...PARAM_UI_GROUPS.advanced]
    expect(grouped.sort()).toEqual(PARAM_DEFS.map((d) => d.key).sort())
    expect(clampSettings()).toEqual(DEFAULTS)
  })

  it('参数格式化由 format 元数据驱动', () => {
    const byKey = Object.fromEntries(PARAM_DEFS.map((d) => [d.key, d]))
    expect(formatParamValue(byKey.epsilon, 0.2)).toBe('20%')
    expect(formatParamValue(byKey.wFreshness, 0.4)).toBe('0.4')
    expect(formatParamValue(byKey.wColor, 0.35)).toBe('0.35')
    expect(formatParamValue(byKey.maxConsecutiveTag, 3)).toBe('3张')
    expect(formatParamValue(byKey.halfLifeDays, 7)).toBe('7天')
    expect(formatParamValue(byKey.maxConsecutiveVideo, 2)).toBe('2个')
  })

  it('特征注册表驱动打分：explainScore 贡献之和与 scoreImage 一致', () => {
    const now = 3_000_000_000_000
    const img = {
      id: 'v:1',
      mediaType: 'video',
      importedAt: now,
      lastViewedAt: now - 3600000,
      viewCount: 4,
      dominantColor: '#ff0000',
      caption: '海边日落',
    }
    const ctx = {
      profile: new Map([[11, 2]]),
      likedTags: new Map([[11, 1]]),
      tagsByImage: new Map([['v:1', [11]]]),
      likedColors: ['#ff0000'],
      likedTokens: new Set(['海边', '日落']),
      videoEngagement: 0.8,
    }
    const cfg = { ...DEFAULTS }
    const score = scoreImage(img, ctx, cfg, now)
    const parts = explainScore(img, ctx, cfg, now)
    expect(parts.map((p) => p.key)).toEqual(
      expect.arrayContaining(['affinity', 'content', 'color', 'caption', 'freshness', 'recent', 'videoEngagement']),
    )
    const sum = parts.reduce((acc, p) => acc + p.contribution, 0)
    expect(sum).toBeCloseTo(score, 10)
    expect(SCORE_FEATURES.every((f) => f.key && f.weightKey && typeof f.compute === 'function')).toBe(true)
  })

  it('关闭视频信号后视频候选与同内容图片评分一致（旧公式等价）', () => {
    const now = 2_000_000_000_000
    const baseCfg = { ...DEFAULTS, wVideoEngagement: 0, wFreshness: 0.4 }
    const ctx = {
      profile: new Map(),
      likedTags: new Map(),
      tagsByImage: new Map(),
      likedColors: [],
      likedTokens: new Set(),
      videoEngagement: 0.9,
    }
    const image = { id: 1, importedAt: now }
    const video = { id: 'v:1', mediaType: 'video', importedAt: now }
    expect(scoreImage(video, ctx, baseCfg, now)).toBeCloseTo(
      scoreImage(image, ctx, baseCfg, now),
      10,
    )
    // 手算旧公式：仅 freshness 项
    expect(scoreImage(image, ctx, baseCfg, now)).toBeCloseTo(0.4, 10)
  })

  it('多样性约束链：标签为硬约束，明暗与视频节奏为软约束', () => {
    expect(DIVERSITY_CONSTRAINTS.map((c) => c.key)).toEqual(['tag', 'tone', 'video'])
    expect(DIVERSITY_CONSTRAINTS.map((c) => c.level)).toEqual(['hard', 'soft', 'soft'])
    const cfg = clampSettings({ maxConsecutiveTag: 2, maxConsecutiveTone: 2, maxConsecutiveVideo: 1 })
    expect(diversityViolationCode([1], null, false, 0, [[1], [1]], [], cfg)).toBe(2)
    expect(diversityViolationCode([9], 0, false, 0, [[1], [2]], [0, 0], cfg)).toBe(1)
    expect(diversityViolationCode([9], 1, true, 1, [[1], [2]], [0, 2], cfg)).toBe(1)
    expect(diversityViolationCode([9], 1, false, 1, [[1], [2]], [0, 2], cfg)).toBe(0)
    expect(diversityViolationCode([9], 1, true, 0, [[1], [2]], [0, 2], cfg)).toBe(0)
  })
})
