import { describe, expect, it } from 'vitest'
import { mediaForFile, mediaOf, assetPathsOf } from '@/services/media/registry'
import {
  captionFromFileName,
  checkBrowserPlayable,
  formatBytes,
  formatDuration,
  isSupportedVideo,
  normalizeVideoMime,
  registerVideoMedia,
  validateVideoFile,
  videoAssetPaths,
  videoExtensionOfMime,
  videoPathsOfHash,
  videoUsageBytes,
} from '@/video/media/videoMedia'
import { MAX_VIDEO_BYTES, VIDEO_MEDIA_TYPE } from '@/video/constants'
import { fitPosterSize, posterSeekMs } from '@/video/services/videoProbe'

describe('视频格式识别与预检工具', () => {
  it('识别常见视频扩展名与 MIME，兼容空 MIME/通用二进制与无扩展名视频', () => {
    const supported = [
      { name: 'a.mp4', type: 'video/mp4' },
      { name: 'a.webm', type: 'video/webm' },
      { name: 'a.mov', type: 'video/quicktime' },
      { name: 'a.m4v', type: 'video/x-m4v' },
      { name: 'a.ogv', type: 'video/ogg' },
      { name: 'b.mp4', type: '' },
      { name: 'c.webm', type: 'application/octet-stream' },
      { name: '1000012345', type: 'video/mp4' },
    ]
    for (const file of supported) expect(isSupportedVideo(file)).toBe(true)
  })

  it('拒绝非视频文件、非白名单视频扩展名与伪装扩展名', () => {
    const rejected = [
      { name: 'note.txt', type: 'text/plain' },
      { name: 'doc.pdf', type: 'application/pdf' },
      { name: 'clip.avi', type: 'video/x-msvideo' },
      { name: 'image.png', type: 'image/png' },
      { name: 'fake.mp4.txt', type: 'video/mp4' },
      { name: 'fake.mp4', type: 'text/plain' },
      { name: 'noext', type: 'text/plain' },
      { name: 'noext', type: '' },
    ]
    for (const file of rejected) expect(isSupportedVideo(file)).toBe(false)
    expect(isSupportedVideo(null)).toBe(false)
  })

  it('归一化 MIME、扩展名与内容寻址路径', () => {
    expect(normalizeVideoMime({ name: 'a.m4v', type: 'video/x-m4v' })).toBe('video/mp4')
    expect(normalizeVideoMime({ name: 'a.webm', type: '' })).toBe('video/webm')
    expect(normalizeVideoMime({ name: 'a', type: 'video/ogg' })).toBe('video/ogg')
    expect(normalizeVideoMime({ name: 'a.unknown', type: '' })).toBe('video/mp4')
    expect(videoExtensionOfMime('video/webm')).toBe('webm')
    expect(videoExtensionOfMime('video/unknown')).toBe('mp4')

    const paths = videoPathsOfHash('abcdef123456')
    expect(paths).toEqual({ base: 'ab/abcdef123456', poster: 'ab/abcdef123456_p.webp' })
    expect(videoAssetPaths({ fileHandle: 'ab/x.mp4', posterPath: 'ab/x_p.webp' })).toEqual([
      'ab/x.mp4',
      'ab/x_p.webp',
    ])
    expect(videoAssetPaths({ fileHandle: 'ab/x.mp4', posterPath: '' })).toEqual(['ab/x.mp4'])
    expect(videoAssetPaths(null)).toEqual([])
  })

  it('导入校验区分空文件、不支持的格式与超过单文件 200MB 上限', () => {
    expect(validateVideoFile(null)).toMatchObject({ ok: false, code: 'missing' })
    expect(validateVideoFile({ name: 'a.txt', type: 'text/plain', size: 10 })).toMatchObject({
      ok: false,
      code: 'unsupported-format',
    })
    expect(validateVideoFile({ name: 'a.mp4', type: 'video/mp4', size: 0 })).toMatchObject({
      ok: false,
      code: 'empty',
    })
    expect(validateVideoFile({ name: 'a.mp4', type: 'video/mp4', size: 10 }, { maxBytes: 5 })).toMatchObject({
      ok: false,
      code: 'too-large',
    })
    expect(validateVideoFile({ name: 'a.mp4', type: 'video/mp4', size: 10 })).toMatchObject({ ok: true })
    expect(validateVideoFile({ name: 'a.mp4', type: 'video/mp4', size: MAX_VIDEO_BYTES }).ok).toBe(true)
    expect(validateVideoFile({ name: 'a.mp4', type: 'video/mp4', size: MAX_VIDEO_BYTES + 1 }).ok).toBe(false)
  })

  it('编码预检仅接受 canPlayType 返回 possibly/probably 的格式', () => {
    expect(checkBrowserPlayable('video/mp4', () => 'probably')).toMatchObject({ ok: true, support: 'probably' })
    expect(checkBrowserPlayable('video/quicktime', () => '')).toMatchObject({ ok: false, support: '' })
    expect(checkBrowserPlayable('video/mp4', () => 'maybe')).toMatchObject({ ok: true })
    expect(checkBrowserPlayable('video/mp4', null)).toMatchObject({ ok: true })
  })

  it('格式化时长/体积/候选配文，并按内容 hash 去重统计占用', () => {
    expect(formatDuration(0)).toBe('0:00')
    expect(formatDuration(5000)).toBe('0:05')
    expect(formatDuration(65000)).toBe('1:05')
    expect(formatDuration(3723000)).toBe('1:02:03')
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(2048)).toBe('2 KB')
    expect(formatBytes(2 * 1024 * 1024)).toBe('2.0 MB')
    expect(captionFromFileName('sunset_beach-final.mp4')).toBe('sunset beach final')
    expect(captionFromFileName('')).toBe('')

    const records = [
      { id: 1, hash: 'h1', size: 100 },
      { id: 2, hash: 'h1', size: 100 },
      { id: 3, hash: 'h2', size: 50 },
    ]
    expect(videoUsageBytes(records)).toBe(150)
    expect(videoUsageBytes([])).toBe(0)
  })

  it('封面抓帧时间与尺寸计算：约 10% 时长处、长边限制且不放大', () => {
    expect(posterSeekMs(10000)).toBe(1000)
    expect(posterSeekMs(0)).toBe(0)
    expect(posterSeekMs(500)).toBeLessThanOrEqual(400)
    expect(fitPosterSize(3840, 2160)).toEqual({ width: 2160, height: 1215, scale: 2160 / 3840 })
    expect(fitPosterSize(640, 480)).toEqual({ width: 640, height: 480, scale: 1 })
    expect(fitPosterSize(0, 0)).toEqual({ width: 0, height: 0, scale: 1 })
  })

  it('通过既有注册表扩展点注册 video 描述符，不影响旧图片回退规则', () => {
    registerVideoMedia()
    expect(mediaOf({ type: VIDEO_MEDIA_TYPE })).toMatchObject({ type: 'video', renderer: 'VideoStage' })
    expect(mediaForFile({ name: 'clip.mp4', type: 'video/mp4' })?.type).toBe('video')
    expect(mediaForFile({ name: 'a.png', type: 'image/png' })?.type).toBe('image')
    expect(mediaOf({})?.type).toBe('image')
    expect(assetPathsOf({ type: 'video', fileHandle: 'aa/a.mp4', posterPath: 'aa/a_p.webp' })).toEqual([
      'aa/a.mp4',
      'aa/a_p.webp',
    ])
  })
})
