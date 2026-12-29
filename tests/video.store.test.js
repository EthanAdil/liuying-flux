import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const h = vi.hoisted(() => ({ files: new Map(), deleted: [], transcode: { result: null, calls: 0 } }))

vi.mock('@/video/services/videoStorage', () => ({
  writeVideoFile: vi.fn(async (path, data) => {
    h.files.set(path, data)
  }),
  readVideoFile: vi.fn(async (path) => {
    if (!h.files.has(path)) throw new Error('missing')
    return h.files.get(path)
  }),
  deleteVideoFile: vi.fn(async (path) => {
    h.deleted.push(path)
    h.files.delete(path)
  }),
  videoStorageEstimate: vi.fn(async () => ({ quota: 0, usage: 0 })),
}))

vi.mock('@/video/services/videoTranscode', () => ({
  transcodeVideoToWebm: vi.fn(async () => {
    h.transcode.calls++
    return h.transcode.result
  }),
}))

vi.mock('@/video/services/videoProbe', () => ({
  probeVideo: vi.fn(async () => ({
    width: 640,
    height: 360,
    durationMs: 3000,
    posterBlob: { size: 100, type: 'image/webp' },
    posterError: '',
  })),
  canPlayVideoMime: vi.fn(() => ({ ok: true, support: 'probably' })),
}))

import { useVideoStore } from '@/video/stores/video'
import { videoRepo } from '@/video/services/videoRepo'
import { db, getDB } from '@/services/db'
import { eventRepo } from '@/repositories/eventRepo'
import { videoFeedKey } from '@/services/media/feedKeys'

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

beforeEach(async () => {
  setActivePinia(createPinia())
  await videoRepo.clearVideos()
  const main = await getDB()
  const tx = main.transaction(['tags', 'imageTags', 'events'], 'readwrite')
  for (const name of ['tags', 'imageTags', 'events']) await tx.objectStore(name).clear()
  await tx.done
  h.files.clear()
  h.deleted.length = 0
  h.transcode.result = null
  h.transcode.calls = 0
})

describe('视频独立 store', () => {
  it('列表/收藏/回收站/容量占比与软上限计算正确', async () => {
    const id1 = await videoRepo.addVideo({
      type: 'video',
      hash: 'h1',
      size: 100,
      importedAt: 100,
      isDeleted: 0,
      isFavorite: 0,
      fileHandle: 'h1/a.mp4',
      posterPath: 'h1/a_p.webp',
    })
    const id2 = await videoRepo.addVideo({
      type: 'video',
      hash: 'h1',
      size: 100,
      importedAt: 200,
      isDeleted: 0,
      isFavorite: 1,
      fileHandle: 'h1/a.mp4',
      posterPath: 'h1/a_p.webp',
      isDuplicate: 1,
      duplicateOf: id1,
    })
    const id3 = await videoRepo.addVideo({
      type: 'video',
      hash: 'h2',
      size: 50,
      importedAt: 300,
      isDeleted: 1,
      deletedAt: 400,
      fileHandle: 'h2/b.webm',
      posterPath: '',
    })

    const store = useVideoStore()
    await store.initialize()
    expect(store.initialized).toBe(true)
    expect(store.videos.map((v) => v.id)).toEqual([id2, id1])
    expect(store.trash.map((v) => v.id)).toEqual([id3])
    expect(store.favoriteCount).toBe(1)
    // 同 hash 重复导入共用同一份 OPFS 文件，仅计一次占用
    expect(store.totalBytes).toBe(150)

    store.setSoftLimit(200)
    expect(store.softLimitBytes).toBe(200)
    expect(store.capacityLevel).toBe('ok')
    store.setSoftLimit(180)
    expect(store.capacityLevel).toBe('near')
    store.setSoftLimit(150)
    expect(store.capacityLevel).toBe('over')

    await store.toggleFavorite(id1)
    expect(store.videos.find((v) => v.id === id1)?.isFavorite).toBe(1)
    expect((await videoRepo.getVideo(id1)).isFavorite).toBe(1)
    await store.toggleFavorite(id1)
    expect((await videoRepo.getVideo(id1)).isFavorite).toBe(0)
  })

  it('软删除、恢复、彻底删除与共享文件引用保护', async () => {
    const base1 = { type: 'video', hash: 'h1', size: 100, fileHandle: 'h1/a.mp4', posterPath: 'h1/a_p.webp' }
    const base2 = { type: 'video', hash: 'h2', size: 50, fileHandle: 'h2/b.webm', posterPath: '' }
    const id1 = await videoRepo.addVideo({ ...base1, importedAt: 100, isDeleted: 0 })
    const id2 = await videoRepo.addVideo({ ...base1, importedAt: 200, isDeleted: 0, isDuplicate: 1, duplicateOf: id1 })
    const id3 = await videoRepo.addVideo({ ...base2, importedAt: 300, isDeleted: 0 })
    h.files.set('h1/a.mp4', 'a')
    h.files.set('h1/a_p.webp', 'p')
    h.files.set('h2/b.webm', 'b')

    const store = useVideoStore()
    await store.initialize()

    await store.softDelete(id1)
    expect(store.videos.map((v) => v.id).sort()).toEqual([id2, id3].sort())
    expect(store.trash.map((v) => v.id)).toEqual([id1])
    expect((await videoRepo.getVideo(id1)).isDeleted).toBe(1)

    await store.restore(id1)
    expect((await videoRepo.getVideo(id1)).isDeleted).toBe(0)
    expect(store.videos.map((v) => v.id).sort()).toEqual([id1, id2, id3].sort())

    // 删除重复记录之一：另一条同 hash 记录仍引用文件，不得删除 OPFS 文件
    await store.purge(id1)
    expect(h.files.has('h1/a.mp4')).toBe(true)
    expect(h.files.has('h1/a_p.webp')).toBe(true)
    expect(h.deleted).toEqual([])
    expect(await videoRepo.getVideo(id1)).toBeUndefined()

    // 删除最后一条引用后清理文件
    await store.purge(id2)
    expect(h.files.has('h1/a.mp4')).toBe(false)
    expect(h.files.has('h1/a_p.webp')).toBe(false)
    expect(h.deleted.sort()).toEqual(['h1/a.mp4', 'h1/a_p.webp'])

    await store.purge(id3)
    expect(h.files.has('h2/b.webm')).toBe(false)
    expect(store.videos).toEqual([])
    expect(store.trash).toEqual([])
    expect(store.totalBytes).toBe(0)
  })

  it('导入状态统一收口到 store：进度回调期间 importing=true，结束后刷新列表与结果', async () => {
    const store = useVideoStore()
    await store.initialize()
    const file = makeFile('beach.mp4', 'video/mp4', 'store-import-bytes')
    const seen = []
    const res = await store.importVideos([file], {
      onProgress: (p) => {
        seen.push({ stage: p.stage, importing: store.importing, phase: store.importState?.phase })
      },
    })

    expect(res.imported).toBe(1)
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every((s) => s.importing === true && s.phase === 'import')).toBe(true)
    expect(seen.some((s) => s.stage === 'probe')).toBe(true)
    expect(store.importing).toBe(false)
    expect(store.importState).toBeNull()
    expect(store.importResult.imported).toBe(1)
    expect(store.videos).toHaveLength(1)
    expect(store.totalBytes).toBe(file.size)

    // 重复校验：返回重复信息并清空校验进度状态
    const scan = await store.checkVideos([file])
    expect(scan.duplicates).toHaveLength(1)
    expect(scan.duplicates[0].name).toBe('beach.mp4')
    expect(store.importing).toBe(false)
    expect(store.importState).toBeNull()

    const dup = await store.importVideos([file], { hashes: scan.hashes, allowDuplicates: true })
    expect(dup.duplicateImported).toBe(1)
    expect(store.videos).toHaveLength(2)
  })

  it('保存配文并更新状态', async () => {
    const id = await videoRepo.addVideo({
      type: 'video',
      hash: 'h-cap',
      size: 10,
      importedAt: 1,
      isDeleted: 0,
      caption: '',
      captionCandidate: 'beach',
      captionStatus: 'candidate',
    })
    const store = useVideoStore()
    await store.initialize()
    await store.saveCaption(id, '  海边日落  ')
    const saved = await videoRepo.getVideo(id)
    expect(saved.caption).toBe('海边日落')
    expect(saved.captionStatus).toBe('confirmed')
  })

  it('喜欢写入共享 like 事件；视频标签读写并在彻底删除时清理共享关联', async () => {
    const id = await videoRepo.addVideo({
      type: 'video',
      hash: 'h-like',
      size: 10,
      importedAt: 1,
      isDeleted: 0,
      isFavorite: 0,
      fileHandle: 'h-like/v.mp4',
      posterPath: '',
    })
    const store = useVideoStore()
    await store.initialize()

    await store.toggleFavorite(id)
    const events = await eventRepo.allEvents()
    expect(events.some((ev) => ev.imageId === videoFeedKey(id) && ev.type === 'like' && ev.mediaType === 'video')).toBe(true)

    const tagId = await db.addTag({ name: '视频标签', color: '#fff', category: '' })
    await store.setVideoTags(id, [tagId])
    expect(await store.tagsForVideo(id)).toEqual([tagId])

    await store.purge(id)
    expect(await store.tagsForVideo(id)).toEqual([])
    const left = await eventRepo.allEvents()
    expect(left.some((ev) => ev.imageId === videoFeedKey(id))).toBe(false)
  })

  it('compressVideo：体积变小时替换为 WebM 并清理旧原文件，保留封面', async () => {
    const id = await videoRepo.addVideo({
      type: 'video',
      hash: 'oldhash',
      mime: 'video/mp4',
      size: 100,
      importedAt: 1,
      isDeleted: 0,
      width: 640,
      height: 360,
      durationMs: 3000,
      fileHandle: 'old/a.mp4',
      posterPath: 'old/a_p.webp',
    })
    h.files.set('old/a.mp4', 'old-video')
    h.files.set('old/a_p.webp', 'poster')
    h.transcode.result = {
      blob: new Blob(['x'.repeat(20)], { type: 'video/webm' }),
      mime: 'video/webm',
      width: 480,
      height: 270,
      durationMs: 3000,
    }
    const store = useVideoStore()
    await store.initialize()

    const res = await store.compressVideo(id, { maxEdge: 480 })
    expect(res).toMatchObject({ compressed: true, before: 100, after: 20, savedBytes: 80 })
    const rec = await videoRepo.getVideo(id)
    expect(rec).toMatchObject({
      mime: 'video/webm',
      size: 20,
      width: 480,
      height: 270,
      posterPath: 'old/a_p.webp',
      compressedFromSize: 100,
    })
    expect(rec.fileHandle.endsWith('.webm')).toBe(true)
    expect(h.files.has(rec.fileHandle)).toBe(true)
    expect(h.files.has('old/a.mp4')).toBe(false)
    expect(h.files.has('old/a_p.webp')).toBe(true)
    expect(store.totalBytes).toBe(20)
  })

  it('compressVideo：未减小时保留原视频；取消时不做任何修改', async () => {
    const id = await videoRepo.addVideo({
      type: 'video',
      hash: 'smallhash',
      mime: 'video/webm',
      size: 10,
      importedAt: 1,
      isDeleted: 0,
      fileHandle: 'sm/b.webm',
      posterPath: '',
    })
    h.files.set('sm/b.webm', 'tiny')
    const store = useVideoStore()
    await store.initialize()

    h.transcode.result = {
      blob: new Blob(['y'.repeat(50)]),
      mime: 'video/webm',
      width: 320,
      height: 240,
      durationMs: 1000,
    }
    const bigger = await store.compressVideo(id, { maxEdge: 480 })
    expect(bigger).toMatchObject({ compressed: false, before: 10, after: 50 })
    expect((await videoRepo.getVideo(id)).fileHandle).toBe('sm/b.webm')
    expect(h.files.has('sm/b.webm')).toBe(true)

    h.transcode.result = { cancelled: true }
    const cancelled = await store.compressVideo(id, { maxEdge: 480 })
    expect(cancelled).toEqual({ cancelled: true })
    expect((await videoRepo.getVideo(id)).size).toBe(10)
  })
})
