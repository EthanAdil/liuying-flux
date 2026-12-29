import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ files: new Map(), writes: [], deletes: [] }))

vi.mock('@/services/storage', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    readFile: vi.fn(async (path) => {
      if (!state.files.has(path)) throw new Error('missing')
      return state.files.get(path)
    }),
    writeFile: vi.fn(async (path, data) => {
      state.files.set(path, data instanceof Blob ? data : new Blob([data]))
      state.writes.push(path)
    }),
    deleteFile: vi.fn(async (path) => {
      state.files.delete(path)
      state.deletes.push(path)
    }),
    makeDerivatives: vi.fn(async () => ({
      width: 100,
      height: 80,
      small: { blob: new Blob(['small']) },
      medium: { blob: new Blob(['medium']) },
    })),
    dominantColor: vi.fn(async () => '#ff0000'),
    storageUsage: vi.fn(async () => ({ quota: 0, usage: 0 })),
  }
})

vi.mock('@/services/captioner', () => ({
  generateCaption: vi.fn(async () => ({ text: '候选配文', source: 'filename' })),
  readTakenAt: vi.fn(async () => null),
}))

import { db, getDB } from '@/services/db'
import { checkImportDuplicates, importFiles } from '@/services/importer'
import { sha256File } from '@/services/storage'

const STORES = ['images', 'tags', 'imageTags', 'events', 'settings']

function makeFile(name, content, type = 'image/jpeg') {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content
  const blob = new Blob([bytes], { type })
  return {
    name,
    type,
    size: bytes.length,
    stream: () => blob.stream(),
    slice: (start, end) => blob.slice(start, end),
  }
}

async function clearAll() {
  const database = await getDB()
  const tx = database.transaction(STORES, 'readwrite')
  for (const name of STORES) await tx.objectStore(name).clear()
  await tx.done
}

beforeEach(async () => {
  state.files.clear()
  state.writes.length = 0
  state.deletes.length = 0
  await clearAll()
})

describe('导入重复校验', () => {
  it('按内容哈希比对已完成导入的图片，而非文件名', async () => {
    const original = makeFile('same-name.jpg', 'image-content-A')
    const hash = await sha256File(original)
    await db.addImage({ hash, originalName: 'existing.jpg', importedAt: 1 })

    const renamedSameContent = makeFile('renamed.png', 'image-content-A', 'image/png')
    const sameNameDifferentContent = makeFile('same-name.jpg', 'image-content-B')
    const unsupported = { name: 'note.txt', type: 'text/plain', size: 3 }

    const scan = await checkImportDuplicates([renamedSameContent, sameNameDifferentContent, unsupported])
    expect(scan.cancelled).toBe(false)
    expect(scan.hashes[0]).toBe(hash)
    expect(scan.hashes[1]).not.toBe(hash)
    expect(scan.hashes[2]).toBe('')
    expect(scan.duplicates).toHaveLength(1)
    expect(scan.duplicates[0]).toMatchObject({
      index: 0,
      name: 'renamed.png',
      hash,
    })
  })

  it('未导入成功的图片不参与重复比对，查询前为空库时返回无重复', async () => {
    const file = makeFile('new.jpg', 'brand-new-content')
    const scan = await checkImportDuplicates([file])
    expect(scan.duplicates).toEqual([])
    expect(scan.hashes[0]).toHaveLength(64)
  })

  it('默认跳过重复；确认继续后导入并标记 isDuplicate，复用同哈希资源不重复写文件', async () => {    const file = makeFile('first.jpg', 'duplicate-content')
    const hash = await sha256File(file)
    const paths = {
      fileHandle: `${hash.slice(0, 2)}/${hash}.jpg`,
      thumbSmall: `${hash.slice(0, 2)}/${hash}_s.webp`,
      thumbMedium: `${hash.slice(0, 2)}/${hash}_m.webp`,
    }
    for (const path of Object.values(paths)) state.files.set(path, new Blob(['asset']))
    const originalId = await db.addImage({
      hash,
      originalName: 'first.jpg',
      width: 100,
      height: 80,
      size: file.size,
      mime: 'image/jpeg',
      captionCandidate: '候选配文',
      captionSource: 'filename',
      dominantColor: '#ff0000',
      derivedVersion: 2,
      importedAt: 1,
      ...paths,
    })

    const copy = makeFile('again.png', 'duplicate-content', 'image/png')
    const skipped = await importFiles([copy], { hashes: [hash] })
    expect(skipped.imported).toBe(0)
    expect(skipped.duplicated).toBe(1)
    expect(state.writes).toHaveLength(0)
    expect((await db.allImages())).toHaveLength(1)

    const imported = await importFiles([copy], { hashes: [hash], allowDuplicates: true })
    expect(imported.imported).toBe(1)
    expect(imported.duplicateImported).toBe(1)
    expect(imported.duplicated).toBe(0)
    expect(state.writes).toHaveLength(0)
    expect(state.deletes).toHaveLength(0)

    const rows = await db.getImagesByHash(hash)
    expect(rows).toHaveLength(2)
    const duplicate = rows.find((r) => r.id !== originalId)
    expect(duplicate.originalName).toBe('again.png')
    expect(duplicate.isDuplicate).toBe(1)
    expect(duplicate.duplicateOf).toBe(originalId)
    expect(duplicate.fileHandle).toBe(paths.fileHandle)
    expect(duplicate.thumbSmall).toBe(paths.thumbSmall)
    expect(duplicate.thumbMedium).toBe(paths.thumbMedium)
    expect(duplicate.captionStatus).toBe('candidate')
  })

  it('PNG（含 x-png/空 MIME 别名）可正常导入，非图片文件被拒绝且不落库', async () => {
    const aliasPng = makeFile('alias.png', 'png-content-x', 'image/x-png')
    const emptyMimePng = makeFile('empty.png', 'png-content-y', '')
    const text = { name: 'note.txt', type: 'text/plain', size: 3 }

    const result = await importFiles([aliasPng, emptyMimePng, text])
    expect(result.imported).toBe(2)
    expect(result.failed).toBe(1)
    expect(result.errors).toEqual(['note.txt: 不支持的格式'])
    expect(result.duplicateImported).toBe(0)

    const rows = await db.allImages()
    expect(rows.map((r) => r.originalName).sort()).toEqual(['alias.png', 'empty.png'])
    for (const row of rows) {
      expect(row.mime).toBe('image/png')
      expect(row.fileHandle.endsWith('.png')).toBe(true)
      expect(row.width).toBe(100)
      expect(row.height).toBe(80)
    }
  })
})
