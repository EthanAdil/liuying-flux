import { describe, expect, it } from 'vitest'
import {
  classifyPickedFiles,
  estimateImportBytes,
  isSupportedImage,
  isSupportedVideo,
} from '@/services/importer'

describe('导入预检工具', () => {
  it('空 MIME 时按扩展名识别图片/视频，并分类文件', () => {
    const image = { name: 'a.JPG', type: '', size: 1000 }
    const video = { name: 'b.mp4', type: '', size: 2000 }
    const other = { name: 'c.txt', type: 'text/plain', size: 300 }
    expect(isSupportedImage(image)).toBe(true)
    expect(isSupportedVideo(video)).toBe(true)
    expect(isSupportedImage(video)).toBe(false)
    const result = classifyPickedFiles([image, video, other])
    expect(result.images).toEqual([image])
    expect(result.videos).toEqual([video])
    expect(result.others).toEqual([other])
  })

  it('导入总占用按保守倍率估算且跳过不支持文件', () => {
    const files = [
      { name: 'a.jpg', type: 'image/jpeg', size: 1000 },
      { name: 'b.png', type: 'image/png', size: 500 },
      { name: 'c.txt', type: 'text/plain', size: 9999 },
    ]
    expect(estimateImportBytes(files)).toBe(Math.round((1000 + 500) * 1.6))
    expect(estimateImportBytes([])).toBe(0)
  })
})
