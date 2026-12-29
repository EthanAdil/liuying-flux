import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  files: new Map(),
  state: { quota: 0, usage: 0, failAtCall: 0, writeCalls: 0, deleteCalls: 0 },
}))

vi.mock('@/video/services/videoStorage', () => ({
  writeVideoFile: vi.fn(async (path, data) => {
    h.state.writeCalls++
    if (h.state.failAtCall && h.state.writeCalls >= h.state.failAtCall) {
      throw new Error('磁盘写入失败')
    }
    h.files.set(path, data)
  }),
  readVideoFile: vi.fn(async (path) => {
    if (!h.files.has(path)) throw new Error('missing')
    return h.files.get(path)
  }),
  deleteVideoFile: vi.fn(async (path) => {
    h.state.deleteCalls++
    h.files.delete(path)
  }),
  videoStorageEstimate: vi.fn(async () => ({ quota: h.state.quota, usage: h.state.usage })),
}))

import { MAX_VIDEO_BYTES } from '@/video/constants'
import {
  checkVideoDuplicates,
  estimateVideoImportBytes,
  importVideoFiles,
} from '@/video/services/videoImporter'
import { videoRepo } from '@/video/services/videoRepo'

const encoder = new TextEncoder()

function makeFile(name, type, content) {
  const bytes = encoder.encode(content)
  return {
    name,
    type,
    size: bytes.length,
    slice(start, end) {
      const part = bytes.slice(start, end)
      return {
        async arrayBuffer() {
          return part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength)
        },
      }
    },
  }
}

const okCanPlay = () => ({ ok: true, support: 'probably' })

function makeProbe(meta = {}) {
  return vi.fn(async () => ({
    width: 1920,
    height: 1080,
    durationMs: 6500,
    posterBlob: { size: 321, type: 'image/webp' },
    posterError: '',
    ...meta,
  }))
}

beforeEach(async () => {
  await videoRepo.clearVideos()
  h.files.clear()
  h.state.quota = 0
  h.state.usage = 0
  h.state.failAtCall = 0
  h.state.writeCalls = 0
  h.state.deleteCalls = 0
})

describe('视频导入校验与预检', () => {
  it('拒绝不支持格式、超过 200MB 与浏览器不支持编码的文件，且不写入任何文件', async () => {
    const txt = makeFile('note.txt', 'text/plain', 'hello')
    const big = makeFile('big.mp4', 'video/mp4', 'x')
    big.size = MAX_VIDEO_BYTES + 1
    const mov = makeFile('clip.mov', 'video/quicktime', 'mov-data')
    const probe = makeProbe()
    const canPlay = (mime) => (mime === 'video/quicktime' ? { ok: false, support: '' } : okCanPlay())

    const res = await importVideoFiles([txt, big, mov], { probe, canPlay })

    expect(res.imported).toBe(0)
    expect(res.failed).toBe(3)
    expect(res.errors.join('\n')).toContain('不支持的视频格式')
    expect(res.errors.join('\n')).toContain('超过单文件上限')
    expect(res.errors.join('\n')).toContain('当前浏览器不支持该编码')
    expect(probe).not.toHaveBeenCalled()
    expect(h.state.writeCalls).toBe(0)
    expect(h.files.size).toBe(0)
    expect(await videoRepo.allVideos()).toEqual([])
  })

  it('导入占用估算仅统计受支持的视频文件', () => {
    const files = [
      { name: 'a.mp4', type: 'video/mp4', size: 1000 },
      { name: 'b.webm', type: 'video/webm', size: 500 },
      { name: 'c.txt', type: 'text/plain', size: 9999 },
    ]
    expect(estimateVideoImportBytes(files)).toBe(1500)
    expect(estimateVideoImportBytes([])).toBe(0)
  })
})

describe('视频导入流程', () => {
  it('导入有效视频：写原文件与封面、记录元数据、进度阶段完整', async () => {
    const file = makeFile('sunset_beach.mp4', 'video/mp4', 'video-bytes-1')
    const stages = []
    const res = await importVideoFiles([file], {
      probe: makeProbe(),
      canPlay: okCanPlay,
      onProgress: (p) => stages.push(p),
    })

    expect(res).toMatchObject({ imported: 1, failed: 0, duplicated: 0, cancelled: false })
    expect(res.bytesImported).toBe(file.size + 321)
    expect(stages.some((p) => p.stage === 'hash')).toBe(true)
    expect(stages.some((p) => p.stage === 'probe')).toBe(true)
    expect(stages.some((p) => p.stage === 'write')).toBe(true)
    expect(stages.some((p) => p.stage === 'done')).toBe(true)

    const rows = await videoRepo.allVideos()
    expect(rows).toHaveLength(1)
    const rec = rows[0]
    expect(rec).toMatchObject({
      type: 'video',
      mime: 'video/mp4',
      width: 1920,
      height: 1080,
      durationMs: 6500,
      originalName: 'sunset_beach.mp4',
      captionCandidate: 'sunset beach',
      captionStatus: 'candidate',
      isDeleted: 0,
      isDuplicate: 0,
      posterStatus: 'ok',
    })
    expect(rec.hash).toHaveLength(64)
    expect(rec.fileHandle).toBe(`${rec.hash.slice(0, 2)}/${rec.hash}.mp4`)
    expect(rec.posterPath).toBe(`${rec.hash.slice(0, 2)}/${rec.hash}_p.webp`)
    expect(h.files.has(rec.fileHandle)).toBe(true)
    expect(h.files.has(rec.posterPath)).toBe(true)
  })

  it('重复检测命中后：默认跳过，确认继续时复用同哈希文件并标注重复', async () => {
    const file = makeFile('sunset_beach.mp4', 'video/mp4', 'video-bytes-1')
    await importVideoFiles([file], { probe: makeProbe(), canPlay: okCanPlay })
    const first = (await videoRepo.allVideos())[0]
    const writesAfterFirst = h.state.writeCalls

    const scan = await checkVideoDuplicates([file, makeFile('other.webm', 'video/webm', 'other')], {})
    expect(scan.cancelled).toBe(false)
    expect(scan.hashes[0]).toBe(first.hash)
    expect(scan.duplicates).toHaveLength(1)
    expect(scan.duplicates[0]).toMatchObject({ name: 'sunset_beach.mp4', existingId: first.id })

    const probeSkip = makeProbe()
    const skipped = await importVideoFiles([file], { probe: probeSkip, canPlay: okCanPlay })
    expect(skipped).toMatchObject({ imported: 0, duplicated: 1 })
    expect(probeSkip).not.toHaveBeenCalled()
    expect(await videoRepo.allVideos()).toHaveLength(1)

    const probeReuse = makeProbe()
    const dup = await importVideoFiles([file], {
      hashes: scan.hashes,
      allowDuplicates: true,
      probe: probeReuse,
      canPlay: okCanPlay,
    })
    expect(dup).toMatchObject({ imported: 1, duplicateImported: 1, bytesImported: 0 })
    expect(probeReuse).not.toHaveBeenCalled()
    expect(h.state.writeCalls).toBe(writesAfterFirst)
    const rows = await videoRepo.allVideos()
    expect(rows).toHaveLength(2)
    const copy = rows.find((r) => r.id !== first.id)
    expect(copy).toMatchObject({
      isDuplicate: 1,
      duplicateOf: first.id,
      fileHandle: first.fileHandle,
      posterPath: first.posterPath,
    })
  })

  it('写入中途失败时回滚已写入文件，不留下孤儿文件', async () => {
    const file = makeFile('clip.mp4', 'video/mp4', 'video-bytes-2')
    h.state.failAtCall = 2 // 原文件写入成功，封面写入失败

    const res = await importVideoFiles([file], { probe: makeProbe(), canPlay: okCanPlay })

    expect(res.imported).toBe(0)
    expect(res.failed).toBe(1)
    expect(res.errors[0]).toContain('磁盘写入失败')
    expect(h.files.size).toBe(0)
    expect(h.state.deleteCalls).toBe(1)
    expect(await videoRepo.allVideos()).toEqual([])
  })

  it('解码失败时给出可读错误并回收资源', async () => {
    const file = makeFile('broken.mp4', 'video/mp4', 'broken')
    const probe = vi.fn(async () => {
      throw new Error('视频无法解码（格式不受支持或文件已损坏）')
    })
    const res = await importVideoFiles([file], { probe, canPlay: okCanPlay })

    expect(res.failed).toBe(1)
    expect(res.errors[0]).toContain('视频无法解码')
    expect(h.state.writeCalls).toBe(0)
    expect(h.files.size).toBe(0)
    expect(await videoRepo.allVideos()).toEqual([])
  })

  it('支持取消：中断后不写文件并返回 cancelled', async () => {
    const file = makeFile('cancel.mp4', 'video/mp4', 'cancel-me')
    let stop = false
    const res = await importVideoFiles([file], {
      probe: makeProbe(),
      canPlay: okCanPlay,
      shouldStop: () => stop,
      onProgress: (p) => {
        if (p.stage === 'hash' && p.stageProgress >= 1) stop = true
      },
    })

    expect(res.cancelled).toBe(true)
    expect(res.imported).toBe(0)
    expect(h.state.writeCalls).toBe(0)
    expect(h.files.size).toBe(0)
    expect(await videoRepo.allVideos()).toEqual([])
  })

  it('容量提醒：超出软上限给 softLimitWarning；剩余空间不足时拒绝导入', async () => {
    const file = makeFile('a.mp4', 'video/mp4', 'small-video')

    const soft = await importVideoFiles([file], {
      probe: makeProbe(),
      canPlay: okCanPlay,
      softLimitBytes: 5,
    })
    expect(soft.imported).toBe(1)
    expect(soft.softLimitWarning).toBe(true)

    await videoRepo.clearVideos()
    h.files.clear()
    h.state.writeCalls = 0
    h.state.quota = 10 * 1024 * 1024 // 小于 MIN_FREE_BYTES(30MB)
    h.state.usage = 0
    const blocked = await importVideoFiles([file], { probe: makeProbe(), canPlay: okCanPlay })
    expect(blocked.quotaWarning).toBe(true)
    expect(blocked.failed).toBe(1)
    expect(blocked.errors[0]).toContain('存储空间不足')
    expect(h.state.writeCalls).toBe(0)
  })
})
