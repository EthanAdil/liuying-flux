import { describe, expect, it, vi } from 'vitest'

vi.mock('@/services/storage', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    makeDerivatives: vi.fn(async () => {
      throw new Error('图片无法解码（格式不受支持或文件已损坏）')
    }),
  }
})

import { isGifFile, isHeicFile } from '@/services/media/image'
import { HEIC_UNSUPPORTED_MESSAGE, IMAGE_IMPORT_STRATEGY } from '@/services/media/imageImport'
import { summarizeImport } from '@/composables/useLibraryImport'
import {
  downloadImageBlob,
  fileStem,
  registerActiveVideo,
  captureVideoFrame,
} from '@/services/media/snapshot'

describe('P3-03 GIF / HEIC 识别与提示', () => {
  it('识别 GIF 与 HEIC / HEIF 文件且不误判普通图片', () => {
    expect(isGifFile({ name: 'a.gif', type: 'image/gif' })).toBe(true)
    expect(isGifFile({ name: 'A.GIF', type: '' })).toBe(true)
    expect(isGifFile({ name: 'a.png', type: 'image/png' })).toBe(false)

    expect(isHeicFile({ name: 'a.heic', type: 'image/heic' })).toBe(true)
    expect(isHeicFile({ name: 'a.HEIF', type: '' })).toBe(true)
    expect(isHeicFile({ name: 'a.jpg', type: 'image/jpeg' })).toBe(false)
    expect(isHeicFile(null)).toBe(false)
  })

  it('导入汇总在含动图时补充「仅保留首帧」说明', () => {
    expect(summarizeImport({ imported: 1, gifNotice: true })).toContain('动图仅保留首帧，以静态图展示与备份')
    expect(summarizeImport({ imported: 1, gifNotice: false })).not.toContain('动图仅保留首帧')
  })

  it('HEIC / HEIF 解码失败映射为可读的转换提示，普通图片保留原错误', async () => {
    const ctx = { file: { name: 'photo.heic', type: 'image/heic', size: 64 }, hooks: {}, written: [] }
    await expect(IMAGE_IMPORT_STRATEGY.createAssets(ctx)).rejects.toThrow(HEIC_UNSUPPORTED_MESSAGE)
    await expect(
      IMAGE_IMPORT_STRATEGY.createAssets({
        ...ctx,
        file: { name: 'broken.jpg', type: 'image/jpeg', size: 64 },
      }),
    ).rejects.toThrow('图片无法解码')
  })
})

describe('P3-03 保存当前画面工具', () => {
  it('文件名清理后保留可读主干', () => {
    expect(fileStem('旅行/照片：01.png')).toBe('旅行-照片-01')
    expect(fileStem('')).toBe('flux')
  })

  it('通过 a[download] 触发图片保存并延迟回收对象 URL', () => {
    vi.useFakeTimers()
    const click = vi.fn()
    const remove = vi.fn()
    const append = vi.fn()
    const createObjectURL = vi.fn(() => 'blob:flux-test')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
    vi.stubGlobal('document', {
      createElement: () => ({ set href(_) {}, set download(_) {}, click, remove }),
      body: { appendChild: append },
    })
    try {
      expect(downloadImageBlob({ size: 12 }, 'shot.png')).toBe('shot.png')
      expect(createObjectURL).toHaveBeenCalledTimes(1)
      expect(click).toHaveBeenCalledTimes(1)
      expect(append).toHaveBeenCalledTimes(1)
      expect(remove).toHaveBeenCalledTimes(1)
      expect(revokeObjectURL).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1000)
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:flux-test')
      expect(() => downloadImageBlob(null)).toThrow('当前画面为空')
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it('注册在播视频元素并在未就绪时给出可读提示', async () => {
    const unregister = registerActiveVideo(null)
    expect(typeof unregister).toBe('function')
    await expect(captureVideoFrame()).rejects.toThrow('视频画面尚未就绪')
    expect(await registerActiveVideo({ videoWidth: 0 })()).toBeUndefined()
  })
})
