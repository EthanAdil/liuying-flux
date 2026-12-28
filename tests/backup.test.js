import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BACKUP_MAGIC,
  BACKUP_VERSION,
  crc32,
  exportBackup,
  referencedPaths,
  restoreBackup,
} from '@/services/backup'
import { db, getDB } from '@/services/db'

const state = vi.hoisted(() => ({ files: new Map(), pruned: [] }))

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

const STORES = ['images', 'tags', 'imageTags', 'events', 'settings']

async function clearAll() {
  const database = await getDB()
  const tx = database.transaction(STORES, 'readwrite')
  for (const name of STORES) await tx.objectStore(name).clear()
  await tx.done
}

function setFile(path, bytes) {
  state.files.set(path, new Blob([Uint8Array.from(bytes)]))
}

async function readBytes(blob) {
  return Array.from(new Uint8Array(await blob.arrayBuffer()))
}

async function seedLibrary() {
  const id1 = await db.addImage({
    hash: 'hash1',
    originalName: 'a.jpg',
    caption: '山',
    importedAt: 100,
    isDeleted: 0,
    isFavorite: 0,
    viewCount: 0,
    fileHandle: 'ha/hash1.jpg',
    thumbSmall: 'ha/hash1_s.webp',
    thumbMedium: 'ha/hash1_m.webp',
  })
  const id2 = await db.addImage({
    hash: 'hash2',
    originalName: 'b.jpg',
    caption: '海',
    importedAt: 200,
    isDeleted: 0,
    isFavorite: 0,
    viewCount: 0,
    fileHandle: 'hb/hash2.jpg',
    thumbSmall: 'hb/hash2_s.webp',
    thumbMedium: 'hb/hash2_m.webp',
  })
  const tag1 = await db.addTag({ name: '风景', color: '#ff3b5c', category: '' })
  const tag2 = await db.addTag({ name: '夜景', color: '#0a84ff', category: '' })
  await db.setImageTags(id1, [tag1])
  await db.setImageTags(id2, [tag1, tag2])
  await db.addEvent({ imageId: id1, type: 'view', dwellMs: 3000, createdAt: 1000 })
  await db.addEvent({ imageId: id2, type: 'like', createdAt: 2000 })
  await db.setSetting('rec.topK', 10)

  setFile('ha/hash1.jpg', [1, 2, 3, 4])
  setFile('ha/hash1_s.webp', [5, 6])
  setFile('ha/hash1_m.webp', [7, 8, 9])
  setFile('hb/hash2.jpg', [10, 11, 12, 13, 14])
  setFile('hb/hash2_s.webp', [15, 16])
  setFile('hb/hash2_m.webp', [17, 18, 19])
  return { id1, id2, tag1, tag2 }
}

beforeEach(async () => {
  await clearAll()
  state.files.clear()
  state.pruned.length = 0
  vi.clearAllMocks()
})

describe('crc32', () => {
  it('与标准测试向量一致', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926)
    expect(crc32(new Uint8Array())).toBe(0)
  })
})

describe('备份导出', () => {
  it('生成二进制容器：包含清单、文件 CRC 与连续偏移，且不再包含 base64', async () => {
    await seedLibrary()
    const progress = []
    const { blob, manifest, skipped } = await exportBackup({ onProgress: (p) => progress.push(p.phase) })

    expect(skipped).toEqual([])
    expect(manifest.version).toBe(BACKUP_VERSION)
    expect(manifest.includeFiles).toBe(true)
    expect(manifest.counts).toMatchObject({ images: 2, tags: 2, imageTags: 3, events: 2, settings: 1, files: 6 })
    expect(manifest.files).toHaveLength(6)

    let offset = 0
    for (const entry of manifest.files) {
      expect(entry.offset).toBe(offset)
      expect(entry.size).toBe(state.files.get(entry.path).size)
      expect(entry.crc32).toBe(crc32(new Uint8Array(await state.files.get(entry.path).arrayBuffer())))
      offset += entry.size
    }

    const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer())
    expect(new TextDecoder().decode(head.slice(0, 8))).toBe(BACKUP_MAGIC)
    const manifestLength = new DataView(head.buffer).getUint32(8, true)
    expect(blob.size).toBe(12 + manifestLength + offset)
    expect(progress).toContain('read')
    expect(progress[progress.length - 1]).toBe('done')
  })

  it('缺失的 OPFS 文件被跳过并记录在 skipped 中', async () => {
    await seedLibrary()
    state.files.delete('hb/hash2_m.webp')
    const { manifest, skipped } = await exportBackup()
    expect(skipped).toEqual(['hb/hash2_m.webp'])
    expect(manifest.files).toHaveLength(5)
    expect(manifest.counts.files).toBe(5)
  })

  it('仅导出元数据时不读取文件', async () => {
    await seedLibrary()
    const { manifest } = await exportBackup({ includeFiles: false })
    expect(manifest.includeFiles).toBe(false)
    expect(manifest.files).toEqual([])
    expect(manifest.skipped).toEqual([])
    expect(manifest.counts.files).toBe(0)
  })

  it('支持取消导出', async () => {
    await seedLibrary()
    await expect(exportBackup({ shouldCancel: () => true })).rejects.toMatchObject({
      code: 'BACKUP_CANCELLED',
    })
  })
})

describe('备份恢复', () => {
  it('覆盖当前数据：清空旧记录、写入备份记录与文件，并清理孤儿引用', async () => {
    await seedLibrary()
    const { blob } = await exportBackup()

    const oldId = await db.addImage({ hash: 'old-hash', importedAt: 50, isDeleted: 0 })
    await db.addTag({ name: '旧标签', color: '#000', category: '' })
    await db.addEvent({ imageId: oldId, type: 'view', createdAt: 1 })
    await db.setSetting('old.key', 'should-disappear')
    setFile('old/old.jpg', [99])

    const result = await restoreBackup(blob)

    expect(result).toMatchObject({ images: 2, tags: 2, filesRestored: 6, format: 'fluxbackup', metadataOnly: false })
    expect(await db.getImage(oldId)).toBeUndefined()
    expect((await db.allImages()).map((i) => i.hash).sort()).toEqual(['hash1', 'hash2'])
    expect((await db.allTags()).map((t) => t.name).sort()).toEqual(['夜景', '风景'])
    expect(await db.getSetting('old.key')).toBeUndefined()
    expect(await db.getSetting('rec.topK')).toBe(10)
    expect(await db.countEvents()).toBe(2)
    expect(await readBytes(state.files.get('ha/hash1.jpg'))).toEqual([1, 2, 3, 4])
    expect(await readBytes(state.files.get('hb/hash2_m.webp'))).toEqual([17, 18, 19])

    await Promise.resolve()
    expect(state.pruned.length).toBeGreaterThan(0)
    expect(state.pruned[0]).toContain('ha/hash1.jpg')
    expect(state.pruned[0]).not.toContain('old/old.jpg')
  })

  it('仅元数据备份恢复后标记 metadataOnly 且不写入图片文件', async () => {
    await seedLibrary()
    const { blob } = await exportBackup({ includeFiles: false })
    const result = await restoreBackup(blob)
    expect(result).toMatchObject({ images: 2, filesRestored: 0, metadataOnly: true })
    expect(await readBytes(state.files.get('ha/hash1.jpg'))).toEqual([1, 2, 3, 4]) // 原有文件未改动
  })

  it('文件 CRC 校验失败时拒绝恢复，数据库保持原状', async () => {
    await seedLibrary()
    const { blob } = await exportBackup()
    const markerId = await db.addImage({ hash: 'marker', importedAt: 1, isDeleted: 0 })

    const raw = new Uint8Array(await blob.arrayBuffer())
    raw[raw.length - 1] ^= 0xff
    await expect(restoreBackup(new Blob([raw]))).rejects.toThrow(/校验失败/)

    expect(await db.getImage(markerId)).toBeTruthy()
    expect(await db.getImageByHash('hash1')).toBeTruthy()
  })

  it('兼容恢复旧版 JSON（v1）备份并清空旧数据', async () => {
    const payload = {
      version: 1,
      exportedAt: 1,
      images: [
        {
          id: 7,
          hash: 'legacy-hash',
          originalName: 'legacy.jpg',
          importedAt: 10,
          isDeleted: 0,
          fileHandle: 'le/legacy.jpg',
        },
      ],
      tags: [{ id: 3, name: '旧版', color: '#fff', category: '' }],
      imageTags: [{ imageId: 7, tagId: 3, source: 'manual' }],
      events: [{ imageId: 7, type: 'view', createdAt: 10 }],
      settings: [{ key: 'rec.topK', value: 5 }],
      files: [{ path: 'le/legacy.jpg', data: 'data:image/jpeg;base64,AQID' }],
    }
    const markerId = await db.addImage({ hash: 'marker', importedAt: 1, isDeleted: 0 })

    const result = await restoreBackup(new Blob([JSON.stringify(payload)], { type: 'application/json' }))

    expect(result).toMatchObject({ images: 1, tags: 1, filesRestored: 1, format: 'json-v1' })
    expect(await db.getImage(markerId)).toBeUndefined()
    expect(await db.getImageByHash('legacy-hash')).toBeTruthy()
    expect(await readBytes(state.files.get('le/legacy.jpg'))).toEqual([1, 2, 3])
  })

  it('拒绝路径越界与非法备份', async () => {
    const badPath = {
      version: 1,
      images: [],
      tags: [],
      imageTags: [],
      events: [],
      settings: [],
      files: [{ path: '../evil.jpg', data: 'data:image/jpeg;base64,AQID' }],
    }
    await expect(
      restoreBackup(new Blob([JSON.stringify(badPath)], { type: 'application/json' })),
    ).rejects.toThrow(/无效文件路径/)
    await expect(restoreBackup(new Blob(['not a backup']))).rejects.toThrow(/不是有效的流影备份文件/)
  })
})

describe('referencedPaths', () => {
  it('汇总原图、派生图与视频封面路径并去重', () => {
    expect(
      referencedPaths([
        { fileHandle: 'a.jpg', thumbSmall: 'a_s.webp', thumbMedium: 'a_m.webp' },
        { fileHandle: 'b.jpg', thumbSmall: 'a_s.webp', posterPath: 'p.webp' },
      ]),
    ).toEqual(['a.jpg', 'a_s.webp', 'a_m.webp', 'b.jpg', 'p.webp'])
  })
})
