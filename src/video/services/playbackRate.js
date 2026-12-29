// 播放倍速配置与格式化（播放器、倍速面板、长按倍速共用同一数据源）

export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2]

export const RATE_OPTIONS = [
  { value: 0.5, tag: '慢放' },
  { value: 0.75, tag: '慢放' },
  { value: 1, tag: '正常' },
  { value: 1.25, tag: '稍快' },
  { value: 1.5, tag: '快放' },
  { value: 2, tag: '快速' },
]

/** 长按画面时的临时倍速 */
export const LONG_PRESS_RATE = 2

export function formatPlaybackRate(rate) {
  const n = Number(rate)
  if (!Number.isFinite(n)) return '1.0x'
  return `${Number.isInteger(n) ? n.toFixed(1) : String(n)}x`
}
