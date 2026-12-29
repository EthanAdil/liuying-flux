import { describe, expect, it } from 'vitest'
import { IMAGE_MEDIA, imageAssetPaths } from '@/services/media/image'
import {
  assetPathsOf,
  listMediaTypes,
  mediaForFile,
  mediaOf,
  registerMedia,
} from '@/services/media/registry'
import { runPipeline } from '@/services/media/pipeline'

describe('媒体类型注册表', () => {
  it('内置注册图片描述符，旧记录与未知类型按 image 回退', () => {
    expect(listMediaTypes().map((m) => m.type)).toContain('image')
    expect(mediaOf({})?.type).toBe('image')
    expect(mediaOf({ type: 'image' })?.type).toBe('image')
    expect(mediaOf({ type: 'legacy-unknown' })?.type).toBe('image')
    expect(mediaOf({ type: 'image' })).toMatchObject({
      accept: IMAGE_MEDIA.accept,
      renderer: 'ImageStage',
      backup: { includeByDefault: true },
    })
  })

  it('按文件解析媒体类型：兼容图片 MIME 别名并拒绝非图片文件', () => {
    expect(mediaForFile({ name: 'a.png', type: 'image/x-png' })?.type).toBe('image')
    expect(mediaForFile({ name: 'a.png', type: '' })?.type).toBe('image')
    expect(mediaForFile({ name: 'a.txt', type: 'text/plain' })).toBeNull()
    expect(mediaForFile({ name: 'a.mp4', type: 'video/mp4' })).toBeNull()
    expect(mediaForFile(null)).toBeNull()
  })

  it('统一解析记录资源路径（含 posterPath），空记录返回空数组', () => {
    const img = {
      fileHandle: 'aa/aa.jpg',
      thumbSmall: 'aa/aa_s.webp',
      thumbMedium: 'aa/aa_m.webp',
      posterPath: '',
    }
    expect(assetPathsOf(img)).toEqual([img.fileHandle, img.thumbSmall, img.thumbMedium])
    expect(assetPathsOf({ ...img, posterPath: 'aa/poster.webp' })).toContain('aa/poster.webp')
    expect(imageAssetPaths(null)).toEqual([])
    expect(assetPathsOf(null)).toEqual([])
  })

  it('注册新描述符时有基础校验，重复注册同类型覆盖', () => {
    expect(() => registerMedia({})).toThrow(/type/)
    const descriptor = {
      type: 'test-media',
      matches: () => false,
      assetPaths: () => [],
    }
    registerMedia(descriptor)
    expect(mediaOf({ type: 'test-media' })).toBe(descriptor)
    expect(mediaForFile({ name: 'x', type: 'application/x-test' })).toBeNull()
  })
})

describe('导入管线执行器', () => {
  it('按顺序执行步骤，返回非 undefined 结果时提前结束', async () => {
    const order = []
    const steps = [
      async (ctx) => {
        order.push('a')
        ctx.value += 1
      },
      async (ctx) => {
        order.push('b')
        if (ctx.stop) return { status: 'cancelled' }
      },
      async () => {
        order.push('c')
      },
    ]
    expect(await runPipeline(steps, { value: 0, stop: false })).toEqual({ status: 'ok' })
    expect(order).toEqual(['a', 'b', 'c'])

    order.length = 0
    expect(await runPipeline(steps, { value: 0, stop: true })).toEqual({ status: 'cancelled' })
    expect(order).toEqual(['a', 'b'])
  })

  it('步骤抛错时向上抛出，由调用方负责回滚', async () => {
    await expect(
      runPipeline(
        [
          async () => undefined,
          async () => {
            throw new Error('write failed')
          },
        ],
        {},
      ),
    ).rejects.toThrow('write failed')
  })
})
