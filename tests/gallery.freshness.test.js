import { describe, expect, it } from 'vitest'
import {
  GALLERY_STALE_DAYS,
  formatGalleryDate,
  formatGalleryFreshnessNotice,
  getGalleryFreshness,
} from '@/services/galleryFreshness'

const NOW = new Date('2026-12-30T00:00:00.000Z')
const daysAgo = (days) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString()

describe('发现图库元数据新鲜度判定', () => {
  it('默认阈值为 7 天，边界按整天数判定', () => {
    expect(GALLERY_STALE_DAYS).toBe(7)
    expect(getGalleryFreshness(daysAgo(6), NOW)).toEqual({ valid: true, ageDays: 6, stale: false })
    expect(getGalleryFreshness(daysAgo(7), NOW)).toEqual({ valid: true, ageDays: 7, stale: true })
    expect(getGalleryFreshness(daysAgo(14), NOW)).toEqual({ valid: true, ageDays: 14, stale: true })
  })

  it('缺少、非法或未来日期均标记为陈旧，未来日期按 0 天处理', () => {
    expect(getGalleryFreshness('', NOW)).toEqual({ valid: false, ageDays: null, stale: true })
    expect(getGalleryFreshness(undefined, NOW)).toEqual({ valid: false, ageDays: null, stale: true })
    expect(getGalleryFreshness('not-a-date', NOW)).toEqual({ valid: false, ageDays: null, stale: true })
    expect(getGalleryFreshness(new Date(NOW.getTime() + 3600_000).toISOString(), NOW)).toEqual({
      valid: true,
      ageDays: 0,
      stale: false,
    })
  })

  it('支持自定义阈值与非法阈值兜底', () => {
    expect(getGalleryFreshness(daysAgo(3), NOW, 3)).toEqual({ valid: true, ageDays: 3, stale: true })
    expect(getGalleryFreshness(daysAgo(8), NOW, 0)).toEqual({ valid: true, ageDays: 8, stale: true })
  })

  it('CI 告警文案在新鲜时不提示，陈旧或日期缺失时说明天数与阈值', () => {
    expect(formatGalleryFreshnessNotice(daysAgo(2), NOW)).toBe('')
    expect(formatGalleryFreshnessNotice(daysAgo(14), NOW)).toContain('已 14 天')
    expect(formatGalleryFreshnessNotice(daysAgo(14), NOW)).toContain('超过 7 天阈值')
    expect(formatGalleryFreshnessNotice('', NOW)).toContain('缺少有效 fetchedAt 日期')
  })

  it('日期格式化对合法日期输出本地日期，对非法日期返回空串', () => {
    expect(formatGalleryDate(daysAgo(14))).toContain('2026')
    expect(formatGalleryDate('bad')).toBe('')
  })
})
