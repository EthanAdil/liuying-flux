import { describe, expect, it } from 'vitest'
import { createSha256, sha256File } from '@/services/storage'

async function subtleHex(data) {
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

describe('流式 SHA-256', () => {
  it('空数据与标准向量', () => {
    expect(createSha256().digestHex()).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    )
    const h = createSha256()
    h.update(new TextEncoder().encode('abc'))
    expect(h.digestHex()).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })

  it('任意分块更新与 Web Crypto 结果一致', async () => {
    const data = new Uint8Array(200000)
    for (let i = 0; i < data.length; i++) data[i] = (i * 31 + 7) & 255
    const hasher = createSha256()
    for (let i = 0; i < data.length; i += 777) hasher.update(data.subarray(i, i + 777))
    expect(hasher.digestHex()).toBe(await subtleHex(data))
  })

  it('sha256File 分块读取文件并报告进度', async () => {
    const data = new TextEncoder().encode('流影 flux streaming hash'.repeat(1000))
    const blob = new Blob([data])
    const progress = []
    const hex = await sha256File(blob, { onProgress: (p) => progress.push(p) })
    expect(hex).toBe(await subtleHex(data))
    expect(progress.length).toBeGreaterThan(0)
    expect(progress[progress.length - 1]).toBe(1)
  })
})
