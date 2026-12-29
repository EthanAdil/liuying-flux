import { describe, expect, it } from 'vitest'
import {
  PLAYBACK_STATES,
  canTransitionPlayback,
  createPlaybackStateMachine,
} from '@/video/services/playbackState'

describe('视频播放状态机', () => {
  it('覆盖显式状态集合与合法迁移链', () => {
    expect(PLAYBACK_STATES).toEqual([
      'idle',
      'loading',
      'ready',
      'playing',
      'paused',
      'ended',
      'error',
      'released',
    ])
    expect(canTransitionPlayback('idle', 'loading')).toBe(true)
    expect(canTransitionPlayback('loading', 'ready')).toBe(true)
    expect(canTransitionPlayback('ready', 'playing')).toBe(true)
    expect(canTransitionPlayback('playing', 'paused')).toBe(true)
    expect(canTransitionPlayback('paused', 'playing')).toBe(true)
    expect(canTransitionPlayback('playing', 'ended')).toBe(true)
    expect(canTransitionPlayback('ended', 'playing')).toBe(true)
    expect(canTransitionPlayback('error', 'loading')).toBe(true)
    expect(canTransitionPlayback('playing', 'released')).toBe(true)
    expect(canTransitionPlayback('released', 'loading')).toBe(true)
  })

  it('拒绝非法迁移（跳过加载直接播放、释放后直接播放）', () => {
    expect(canTransitionPlayback('idle', 'playing')).toBe(false)
    expect(canTransitionPlayback('released', 'playing')).toBe(false)
    expect(canTransitionPlayback('idle', 'ended')).toBe(false)
    expect(canTransitionPlayback('unknown', 'playing')).toBe(false)
  })

  it('实例迁移回调、同状态幂等、release 与 onChange 异常隔离', () => {
    const events = []
    const machine = createPlaybackStateMachine({
      initial: 'idle',
      onChange: (next, prev) => events.push(`${prev}->${next}`),
    })
    expect(machine.state).toBe('idle')
    expect(machine.transition('playing')).toBe(false)
    expect(machine.state).toBe('idle')
    expect(machine.transition('loading')).toBe(true)
    expect(machine.transition('loading')).toBe(true) // 同状态幂等
    expect(machine.transition('playing')).toBe(true)
    expect(machine.transition('paused')).toBe(true)
    expect(machine.release()).toBe(true)
    expect(machine.state).toBe('released')
    expect(machine.transition('playing')).toBe(false)
    expect(events).toEqual(['idle->loading', 'loading->playing', 'playing->paused', 'paused->released'])
    expect(machine.reset()).toBe(true)
    expect(machine.state).toBe('idle')

    const noisy = createPlaybackStateMachine({
      onChange: () => {
        throw new Error('listener failed')
      },
    })
    expect(noisy.transition('loading')).toBe(true)
    expect(noisy.state).toBe('loading')
  })
})
