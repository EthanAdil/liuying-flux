import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  files: new Map(),
  videoFiles: new Map(),
  pruned: [],
  videoPruned: [],
}))

vi.mock('@/services/storage', () => ({
  readFile: vi.fn(async (path) => {
    if (!state.files.has(path)) throw new Error('missing')
    return state.files.get(path)
  }),
  writeFile: vi.fn(async (path, data) => {
    state.files.set(path, data instanceof Blob ? data : new Blob([data]))
  }),
  writeFileStream: vi.fn(async (path, readable, { onChunk, verify } = {}) => {
    const chunks = []
    for await (const chunk of readable) {
      chunks.push(chunk)
      onChunk?.(chunk)
    }
    if (verify) await verify()
    state.files.set(path, new Blob(chunks))
  }),
  pruneOrphanFiles: vi.fn(async (referenced) => {
    state.pruned.push([...referenced])
    return { scanned: 0, kept: 0, removed: 0 }
  }),
}))

vi.mock('@/video/services/videoStorage', () => ({
  readVideoFile: vi.fn(async (path) => {
    if (!state.videoFiles.has(path)) throw new Error('missing')
    return state.videoFiles.get(path)
  }),
  writeVideoFileStream: vi.fn(async (path, readable, { onChunk, verify } = {}) => {
    const chunks = []
    for await (const chunk of readable) {
      chunks.push(chunk)
      onChunk?.(chunk)
    }
    if (verify) await verify()
    state.videoFiles.set(path, new Blob(chunks))
  }),
  pruneOrphanVideoFiles: vi.fn(async (referenced) => {
    state.videoPruned.push([...referenced])
    return { scanned: 0, kept: 0, removed: 0 }
  }),
}))

import {
  crc32,
  exportBackup,
  referencedVideoPaths,
  restoreBackup,
} from '@/services/backup'
import { db, getDB } from '@/services/db'
import { videoRepo } from '@/video/services/videoRepo'

const STORES = ['images', 'tags', 'imageTags', 'events', 'settings']

async function clearMain() {
  const database = await getDB()
  const tx = database.transaction(STORES, 'readwrite')
  for (const name of STORES) await tx.objectStore(name).clear()
  await tx.done
}

function setImageFile(path, bytes) {
  state.files.set(path, new Blob([Uint8Array.from(bytes)]))
}
function setVideoFile(path, bytes) {
  state.videoFiles.set(path, new Blob([Uint8Array.from(bytes)]))
}
async function readBytes(blob) {
  return Array.from(new Uint8Array(await blob.arrayBuffer()))
}

async function seedBoth() {
  const imageId = await db.addImage({
    hash: 'ihash',
    originalName: 'a.jpg',
    importedAt: 100,
    isDeleted: 0,
    fileHandle: 'ih/a.jpg',
    thumbSmall: 'ih/a_s.webp',
    thumbMedium: 'ih/a_m.webp',
  })
  const videoId = await videoRepo.addVideo({
    type: 'video',
    hash: 'vhash',
    mime: 'video/mp4',
    originalName: 'v.mp4',
    durationMs: 3000,
    width: 640,
    height: 360,
    size: 6,
    importedAt: 200,
    isDeleted: 0,
    fileHandle: 'vh/v.mp4',
    posterPath: 'vh/v_p.webp',
  })
  setImageFile('ih/a.jpg', [1, 2, 3])
  setImageFile('ih/a_s.webp', [4])
  setImageFile('ih/a_m.webp', [5, 6])
  setVideoFile('vh/v.mp4', [10, 11, 12, 13, 14, 15])
  setVideoFile('vh/v_p.webp', [20, 21])
  return { imageId, videoId }
}

beforeEach(async () => {
  await clearMain()
  await videoRepo.clearVideos()
  state.files.clear()
  state.videoFiles.clear()
  state.pruned.length = 0
  state.videoPruned.length = 0
  vi.clearAllMocks()
})

describe('视频选择性备份', () => {
  it('referencedVideoPaths 汇总原文件与封面并去重', () => {
    expect(
      referencedVideoPaths([
        { fileHandle: 'a/v.mp4', posterPath: 'a/v_p.webp' },
        { fileHandle: 'b/w.webm', posterPath: 'a/v_p.webp' },
        { fileHandle: 'b/w.webm', posterPath: '' },
      ]),
    ).toEqual(['a/v.mp4', 'a/v_p.webp', 'b/w.webm'])
  })

  it('默认备份包含视频元数据但不包含视频文件；显式 includeVideos 才打包视频文件', async () => {
    await seedBoth()

    const def = await exportBackup()
    expect(def.manifest.includeFiles).toBe(true)
    expect(def.manifest.includeVideos).toBe(false)
    expect(def.manifest.counts).toMatchObject({ images: 1, videos: 1, files: 3, videoFiles: 0 })
    expect(def.manifest.data.videos).toHaveLength(1)
    expect(def.manifest.files.every((f) => f.root !== 'videos')).toBe(true)

    const all = await exportBackup({ includeVideos: true })
    expect(all.manifest.includeVideos).toBe(true)
    expect(all.manifest.counts).toMatchObject({ images: 1, videos: 1, files: 5, imageFiles: 3, videoFiles: 2 })
    const videoEntries = all.manifest.files.filter((f) => f.root === 'videos')
    expect(videoEntries.map((f) => f.path).sort()).toEqual(['vh/v.mp4', 'vh/v_p.webp'])
    for (const entry of videoEntries) {
      const blob = state.videoFiles.get(entry.path)
      expect(entry.size).toBe(blob.size)
      expect(entry.crc32).toBe(crc32(new Uint8Array(await blob.arrayBuffer())))
    }
    expect(all.skipped).toEqual([])
  })

  it('仅元数据导出仍保留视频元数据但不读取任何文件', async () => {
    await seedBoth()
    const res = await exportBackup({ includeFiles: false })
    expect(res.manifest.includeFiles).toBe(false)
    expect(res.manifest.includeVideos).toBe(false)
    expect(res.manifest.files).toEqual([])
    expect(res.manifest.counts).toMatchObject({ images: 1, videos: 1, files: 0, videoFiles: 0 })
  })

  it('含视频备份可完整恢复视频记录与 OPFS 视频文件（写入视频目录）', async () => {
    await seedBoth()
    const { blob } = await exportBackup({ includeVideos: true })

    await clearMain()
    await videoRepo.clearVideos()
    state.files.clear()
    state.videoFiles.clear()

    const result = await restoreBackup(blob)

    expect(result).toMatchObject({
      images: 1,
      videos: 1,
      filesRestored: 5,
      videoFilesRestored: 2,
      format: 'fluxbackup',
      metadataOnly: false,
    })
    const rows = await videoRepo.allVideos()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      hash: 'vhash',
      fileHandle: 'vh/v.mp4',
      posterPath: 'vh/v_p.webp',
      durationMs: 3000,
    })
    expect(await readBytes(state.videoFiles.get('vh/v.mp4'))).toEqual([10, 11, 12, 13, 14, 15])
    expect(await readBytes(state.videoFiles.get('vh/v_p.webp'))).toEqual([20, 21])
    await Promise.resolve()
    expect(state.videoPruned.length).toBeGreaterThan(0)
    expect(state.videoPruned[0]).toEqual(expect.arrayContaining(['vh/v.mp4', 'vh/v_p.webp']))
  })

  it('默认（不含视频文件）备份恢复会还原视频元数据但不写入视频文件', async () => {
    await seedBoth()
    const { blob } = await exportBackup()
    await videoRepo.clearVideos()
    state.videoFiles.clear()

    const result = await restoreBackup(blob)

    expect(result).toMatchObject({ images: 1, videos: 1, videoFilesRestored: 0 })
    expect(await videoRepo.allVideos()).toHaveLength(1)
    expect(state.videoFiles.size).toBe(0)
  })

  it('旧版 JSON 备份（无 videos 字段）恢复时不清空已有视频库', async () => {
    await videoRepo.addVideo({
      type: 'video',
      hash: 'keep-me',
      importedAt: 1,
      isDeleted: 0,
      originalName: 'keep.mp4',
    })
    const payload = {
      version: 1,
      exportedAt: 1,
      images: [],
      tags: [],
      imageTags: [],
      events: [],
      settings: [],
      files: [],
    }
    const result = await restoreBackup(new Blob([JSON.stringify(payload)], { type: 'application/json' }))
    expect(result).toMatchObject({ images: 0, videos: 0, format: 'json-v1' })
    const videos = await videoRepo.allVideos()
    expect(videos).toHaveLength(1)
    expect(videos[0].hash).toBe('keep-me')
  })
})
