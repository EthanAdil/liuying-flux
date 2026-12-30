import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SCHEMA_VERSION,
  V3_MAGIC,
  V3_VERSION,
  buildV3Backup,
  unwrapV3Backup,
} from '@/services/backupV3'
import { exportBackup, restoreBackup } from '@/services/backup'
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
  pruneOrphanFiles: vi.fn(async () => ({ scanned: 0, kept: 0, removed: 0 })),
}))

const STORES = ['images', 'tags', 'imageTags', 'events', 'settings']

function headBytesOf(blob) {
  return blob.slice(0, 32).arrayBuffer().then((buf) => new Uint8Array(buf))
}

async function readText(blob) {
  return blob.text()
}

beforeEach(async () => {
  const database = await getDB()
  const tx = database.transaction(STORES, 'readwrite')
  for (const name of STORES) await tx.objectStore(name).clear()
  await tx.done
  state.files.clear()
  state.pruned.length = 0
})

describe('P3-04 v3 容器加密与压缩', () => {
  it('压缩打包后可无损解包，头含 version=3 与 schemaVersion=1', async () => {
    const body = new Blob([JSON.stringify({ marker: 'SECRET-PLAINTEXT', repeat: 'AB'.repeat(4000) })])
    const { blob, header } = await buildV3Backup({ bodyBlob: body, compress: true })
    const head = await headBytesOf(blob)
    expect(new TextDecoder().decode(head.slice(0, 8))).toBe(V3_MAGIC)
    expect(header.version).toBe(V3_VERSION)
    expect(header.schemaVersion).toBe(SCHEMA_VERSION)
    expect(header.encrypted).toBe(false)
    expect(header.compression).toBe('gzip')
    expect(blob.size).toBeLessThan(body.size)
    const { bodyBlob } = await unwrapV3Backup(blob, head)
    expect(await readText(bodyBlob)).toBe(await readText(body))
  })

  it('口令短语加密后密文不含明文，正确口令可恢复、错误/缺失口令有明确错误码', async () => {
    const body = new Blob([JSON.stringify({ marker: 'SUPER-SECRET-DATA', payload: 'x'.repeat(5000) })])
    const { blob, header } = await buildV3Backup({
      bodyBlob: body,
      passphrase: 'correct horse battery staple',
      compress: true,
    })
    const head = await headBytesOf(blob)
    const raw = await blob.arrayBuffer()
    expect(new TextDecoder().decode(raw)).not.toContain('SUPER-SECRET-DATA')
    expect(header.encrypted).toBe(true)
    expect(header.cipher).toBe('AES-256-GCM')
    expect(header.payloadBytes).toBe(body.size)

    await expect(unwrapV3Backup(blob, head)).rejects.toMatchObject({ code: 'BACKUP_PASSPHRASE_REQUIRED' })
    await expect(unwrapV3Backup(blob, head, { passphrase: 'wrong' })).rejects.toMatchObject({
      code: 'BACKUP_PASSPHRASE_INVALID',
    })
    const { bodyBlob } = await unwrapV3Backup(blob, head, {
      passphrase: 'correct horse battery staple',
    })
    expect(await readText(bodyBlob)).toBe(await readText(body))
  })

  it('分块加密时篡改单个密块会导致校验失败且不泄露内容', async () => {
    const body = new Blob(['A'.repeat(4 * 1024 * 1024 + 1000)])
    const { blob } = await buildV3Backup({ bodyBlob: body, passphrase: 'secret', compress: false })
    const bytes = new Uint8Array(await blob.arrayBuffer())
    // 修改第二块密文的一个字节
    const headerLen = new DataView(bytes.buffer).getUint32(8, true)
    const firstLen = new DataView(bytes.buffer).getUint32(12 + headerLen, true)
    const secondLenOffset = 12 + headerLen + 4 + firstLen
    bytes[secondLenOffset + 20] ^= 0xff
    const tampered = new Blob([bytes])
    const head = new Uint8Array(await tampered.slice(0, 32).arrayBuffer())
    await expect(unwrapV3Backup(tampered, head, { passphrase: 'secret' })).rejects.toMatchObject({
      code: 'BACKUP_PASSPHRASE_INVALID',
    })
  })

  it('与 exportBackup / restoreBackup 联动：加密压缩备份可完整往返恢复，现行 v2 仍可恢复', async () => {
    await db.addImage({
      hash: 'p3hash',
      originalName: 'sea.jpg',
      caption: '海',
      importedAt: 100,
      isDeleted: 0,
      isFavorite: 0,
      viewCount: 0,
      fileHandle: 'p3/p3hash.jpg',
      thumbSmall: 'p3/p3hash_s.webp',
      thumbMedium: 'p3/p3hash_m.webp',
    })
    state.files.set('p3/p3hash.jpg', new Blob([new Uint8Array([1, 2, 3, 4, 5])]))
    state.files.set('p3/p3hash_s.webp', new Blob([new Uint8Array([6, 7])]))
    state.files.set('p3/p3hash_m.webp', new Blob([new Uint8Array([8, 9, 10])]))

    const { blob: enc, format } = await exportBackup({ passphrase: 'my-pass', compress: true })
    expect(format).toBe('fluxbackup-v3')
    await expect(restoreBackup(enc)).rejects.toMatchObject({ code: 'BACKUP_PASSPHRASE_REQUIRED' })
    await expect(restoreBackup(enc, { passphrase: 'bad' })).rejects.toMatchObject({
      code: 'BACKUP_PASSPHRASE_INVALID',
    })
    const res = await restoreBackup(enc, { passphrase: 'my-pass' })
    expect(res).toMatchObject({ images: 1, filesRestored: 3, format: 'fluxbackup-v3', encrypted: true })
    expect(res.compression).toBe('gzip')

    // 现行 v2 容器（默认 exportBackup）继续走原恢复路径
    const { blob: v2 } = await exportBackup()
    const v2Res = await restoreBackup(v2)
    expect(v2Res).toMatchObject({ images: 1, filesRestored: 3, format: 'fluxbackup' })
  })
})
