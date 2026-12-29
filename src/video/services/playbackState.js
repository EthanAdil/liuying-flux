// 播放状态机（状态模式纯函数模块）：显式约束播放器生命周期，便于单测与资源释放审计。
// 状态：idle → loading → ready/playing ↔ paused → ended/error → released

export const PLAYBACK_STATES = [
  'idle',
  'loading',
  'ready',
  'playing',
  'paused',
  'ended',
  'error',
  'released',
]

const TRANSITIONS = {
  idle: ['loading', 'released'],
  loading: ['ready', 'playing', 'paused', 'error', 'released'],
  ready: ['playing', 'paused', 'error', 'released'],
  playing: ['paused', 'ended', 'error', 'released'],
  paused: ['playing', 'loading', 'ended', 'error', 'released'],
  ended: ['loading', 'playing', 'paused', 'released'],
  error: ['loading', 'released'],
  // 释放后允许重新建立播放源（重新激活 / 重新绑定 src）
  released: ['idle', 'loading'],
}

export function canTransitionPlayback(from, to) {
  if (!from || !to) return false
  if (from === to) return true
  return (TRANSITIONS[from] || []).includes(to)
}

/**
 * 创建播放状态机实例。
 * transition 返回 true 表示迁移成功（或同状态无操作），false 表示非法迁移。
 */
export function createPlaybackStateMachine({ initial = 'idle', onChange } = {}) {
  let state = PLAYBACK_STATES.includes(initial) ? initial : 'idle'

  function transition(next) {
    if (!PLAYBACK_STATES.includes(next)) return false
    if (next === state) return true
    if (!canTransitionPlayback(state, next)) return false
    const prev = state
    state = next
    try {
      onChange?.(next, prev)
    } catch {
      /* 监听器异常不影响状态机本身 */
    }
    return true
  }

  return {
    get state() {
      return state
    },
    can(next) {
      return canTransitionPlayback(state, next)
    },
    transition,
    reset() {
      return transition('idle')
    },
    release() {
      return transition('released')
    },
  }
}
