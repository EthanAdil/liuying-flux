import { describe, expect, it } from 'vitest'
import {
  TRANSCODE_PRESETS,
  chooseTranscodeProfile,
  pickRecorderMime,
  transcodeSupport,
} from '@/video/services/videoTranscode'

describe('视频转码压缩纯工具', () => {
  it('按目标长边缩小输出尺寸（偶数）并计算高画质目标码率，小尺寸不放大', () => {
    expect(TRANSCODE_PRESETS.map((p) => p.maxEdge)).toEqual([480, 720, 1080, 4320])
    expect(chooseTranscodeProfile({ width: 1920, height: 1080, maxEdge: 480 })).toEqual({
      width: 480,
      height: 270,
      videoBitsPerSecond: 1_200_000,
      audioBitsPerSecond: 192_000,
    })
    expect(chooseTranscodeProfile({ width: 640, height: 480, maxEdge: 1080 })).toEqual({
      width: 640,
      height: 480,
      videoBitsPerSecond: Math.round(640 * 480 * 4),
      audioBitsPerSecond: 192_000,
    })
    const p = chooseTranscodeProfile({ width: 3840, height: 2160, maxEdge: 720 })
    expect(p.width).toBe(720)
    expect(p.height).toBeLessThanOrEqual(406)
    expect(p.height % 2).toBe(0)
    expect(p.videoBitsPerSecond).toBeGreaterThanOrEqual(1_200_000)
    expect(p.videoBitsPerSecond).toBeLessThanOrEqual(16_000_000)
    const original = chooseTranscodeProfile({ width: 3840, height: 2160, maxEdge: 4320 })
    expect(original).toEqual({
      width: 3840,
      height: 2160,
      videoBitsPerSecond: 16_000_000,
      audioBitsPerSecond: 192_000,
    })
  })

  it('按优先级选择 WebM 录制编码，不支持时返回空串', () => {
    expect(pickRecorderMime((t) => t === 'video/webm;codecs=vp8,opus')).toBe(
      'video/webm;codecs=vp8,opus',
    )
    expect(pickRecorderMime((t) => t === 'video/webm')).toBe('video/webm')
    expect(
      pickRecorderMime((t) => t.includes('vp9') || t.includes('vp8')),
    ).toBe('video/webm;codecs=vp9,opus')
    expect(pickRecorderMime(() => false)).toBe('')
    expect(
      pickRecorderMime(() => {
        throw new Error('probe failed')
      }),
    ).toBe('')
  })

  it('非浏览器环境明确提示不支持转码', () => {
    const support = transcodeSupport()
    expect(support.ok).toBe(false)
    expect(support.reason).toContain('不支持')
  })
})
