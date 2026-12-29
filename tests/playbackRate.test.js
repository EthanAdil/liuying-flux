import { describe, expect, it } from 'vitest'
import {
  LONG_PRESS_RATE,
  PLAYBACK_RATES,
  RATE_OPTIONS,
  formatPlaybackRate,
} from '@/video/services/playbackRate'

describe('播放倍速配置与展示格式', () => {
  it('提供 6 档倍速与对应中文标签，长按倍速固定为 2.0x', () => {
    expect(PLAYBACK_RATES).toEqual([0.5, 0.75, 1, 1.25, 1.5, 2])
    expect(RATE_OPTIONS.map((o) => o.value)).toEqual(PLAYBACK_RATES)
    expect(RATE_OPTIONS.every((o) => typeof o.tag === 'string' && o.tag.length > 0)).toBe(true)
    expect(LONG_PRESS_RATE).toBe(2)
  })

  it('倍速文案格式统一（整数补一位小数、小数原样展示）', () => {
    expect(formatPlaybackRate(1)).toBe('1.0x')
    expect(formatPlaybackRate(2)).toBe('2.0x')
    expect(formatPlaybackRate(0.75)).toBe('0.75x')
    expect(formatPlaybackRate(1.5)).toBe('1.5x')
    expect(formatPlaybackRate('bad')).toBe('1.0x')
  })
})
