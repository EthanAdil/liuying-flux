import { describe, expect, it } from 'vitest'
import { estimateImportBytes, isSupportedImage } from '@/services/importer'

describe('导入预检工具', () => {
  it('仅识别常见图片格式，兼容 PNG/JPG 的 MIME 别名与扩展名兜底', () => {
    const supported = [
      { name: 'a.png', type: 'image/png' },
      { name: 'a.jpg', type: 'image/jpeg' },
      { name: 'a.jpeg', type: 'image/jpeg' },
      { name: 'a.gif', type: 'image/gif' },
      { name: 'a.webp', type: 'image/webp' },
      // 部分系统/文件管理器把 PNG/JPG 标成非标准 MIME、空 MIME 或通用二进制
      { name: 'b.png', type: 'image/x-png' },
      { name: 'c.png', type: 'image/apng' },
      { name: 'd.PNG', type: '' },
      { name: 'e.png', type: 'application/octet-stream' },
      { name: 'f.jpg', type: 'image/jpg' },
      // Android content:// 临时文件名无扩展名，按图片 MIME 识别
      { name: '1000012345', type: 'image/png' },
    ]
    for (const file of supported) expect(isSupportedImage(file)).toBe(true)
  })

  it('拒绝非图片文件与伪装成图片后缀的文本', () => {
    const rejected = [
      { name: 'note.txt', type: 'text/plain' },
      { name: 'note.txt', type: '' },
      { name: 'doc.pdf', type: 'application/pdf' },
      { name: 'clip.mp4', type: 'video/mp4' },
      { name: 'fake.txt', type: 'image/png' },
      { name: 'fake.png.txt', type: 'text/plain' },
      { name: 'image.svg', type: 'image/svg+xml' },
      { name: 'noext', type: 'text/plain' },
    ]
    for (const file of rejected) expect(isSupportedImage(file)).toBe(false)
    expect(isSupportedImage(null)).toBe(false)
    expect(estimateImportBytes(rejected)).toBe(0)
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
