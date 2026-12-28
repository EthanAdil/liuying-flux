import { describe, expect, it } from 'vitest'
import { buildPreloadPaths } from '@/composables/useFeedPreload'

const images = [
  { id: 1, fileHandle: 'o1', thumbMedium: 'm1', width: 4000, height: 3000 },
  { id: 2, fileHandle: 'o2', thumbMedium: 'm2', width: 6000, height: 4000 }, // 24MP
  { id: 3, fileHandle: 'o3', thumbMedium: 'm3', width: 1000, height: 1000 },
]
const imagesById = new Map(images.map((img) => [img.id, img]))
const feedIds = [1, 2, 3]

describe('相邻预加载策略', () => {
  it('低内存设备不预加载相邻原图，只预热中图', () => {
    expect(buildPreloadPaths({ activeIndex: 0, feedIds, imagesById, deviceMemory: 4 })).toEqual([
      'm2',
      'm3',
    ])
  })

  it('中内存设备仅对不超过 12MP 的下一张预加载原图', () => {
    // 下一张 24MP 超过阈值 → 退回中图
    expect(buildPreloadPaths({ activeIndex: 0, feedIds, imagesById, deviceMemory: 6 })).toEqual([
      'm2',
      'm3',
    ])
    // 下一张 1MP → 允许原图；上一张不预加载原图
    expect(buildPreloadPaths({ activeIndex: 1, feedIds, imagesById, deviceMemory: 6 })).toEqual([
      'o3',
      'm3',
      'm1',
    ])
  })

  it('高内存设备预加载下一张与上一张原图', () => {
    expect(buildPreloadPaths({ activeIndex: 1, feedIds, imagesById, deviceMemory: 8 })).toEqual([
      'o3',
      'm3',
      'o1',
      'm1',
    ])
  })

  it('无有效位置或空队列时返回空列表', () => {
    expect(buildPreloadPaths({ activeIndex: -1, feedIds, imagesById, deviceMemory: 8 })).toEqual([])
    expect(buildPreloadPaths({ activeIndex: 0, feedIds: [], imagesById, deviceMemory: 8 })).toEqual([])
  })
})
