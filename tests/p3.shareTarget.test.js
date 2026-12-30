import { beforeEach, describe, expect, it } from 'vitest'
import {
  SHARE_DB_NAME,
  SHARE_STORE,
  classifyShareRecords,
  clearShareBatch,
  isShareAcceptable,
  loadLatestShareBatch,
  openShareDB,
  shareMediaType,
  shareRecordToFile,
  shareTargetManifest,
} from '@/services/shareTarget'

async function putRecords(records) {
  const db = await openShareDB()
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE, 'readwrite')
      const store = tx.objectStore(SHARE_STORE)
      for (const rec of records) store.add(rec)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

beforeEach(async () => {
  await new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(SHARE_DB_NAME)
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
  })
})

describe('P3-01 Web Share Target 声明与暂存', () => {
  it('清单声明支持图片与视频、多文件 POST multipart', () => {
    const manifest = shareTargetManifest
    expect(manifest.action).toBe('share-target')
    expect(manifest.method).toBe('POST')
    expect(manifest.enctype).toBe('multipart/form-data')
    expect(manifest.params.files[0].name).toBe('files')
    expect(manifest.params.files[0].accept).toContain('image/*')
    expect(manifest.params.files[0].accept).toContain('video/*')
  })

  it('按类型识别图片与视频并过滤不支持的格式', () => {
    expect(shareMediaType({ name: 'a.jpg', type: 'image/jpeg' })).toBe('image')
    expect(shareMediaType({ name: 'clip.mp4', type: '' })).toBe('video')
    expect(shareMediaType({ name: 'note.txt', type: 'text/plain' })).toBe('')
    expect(isShareAcceptable({ name: 'a.png', type: 'image/png' })).toBe(true)
    expect(isShareAcceptable({ name: 'clip.webm', type: 'video/webm' })).toBe(true)
    expect(isShareAcceptable({ name: 'note.txt', type: 'text/plain' })).toBe(false)
    expect(isShareAcceptable({ name: 'doc.pdf', type: 'application/pdf' })).toBe(false)
  })

  it('分类时自动勾选受支持项并标注不支持原因', () => {
    const items = classifyShareRecords([
      { id: 1, name: 'a.png', type: 'image/png', blob: new Blob(['a']) },
      { id: 2, name: 'b.mp4', type: 'video/mp4', blob: new Blob(['b']) },
      { id: 3, name: 'c.txt', type: 'text/plain', blob: new Blob(['c']) },
    ])
    expect(items.map((i) => [i.mediaType, i.supported, i.selected])).toEqual([
      ['image', true, true],
      ['video', true, true],
      ['', false, false],
    ])
    expect(items[2].reason).toBe('不支持的格式')
  })

  it('读取最新批次并清理过期暂存；确认/取消后清空批次不留孤儿', async () => {
    const now = Date.now()
    await putRecords([
      { batchId: 'stale', addedAt: now - 20 * 60 * 1000, name: 'old.jpg', type: 'image/jpeg', size: 1, blob: new Blob(['o']) },
      { batchId: 'b1', addedAt: now - 1000, name: 'first.jpg', type: 'image/jpeg', size: 2, blob: new Blob(['1']) },
      { batchId: 'b2', addedAt: now, name: 'a.png', type: 'image/png', size: 3, blob: new Blob(['2']) },
      { batchId: 'b2', addedAt: now, name: 'clip.mp4', type: 'video/mp4', size: 4, blob: new Blob(['3']) },
    ])
    const batch = await loadLatestShareBatch(now)
    expect(batch.batchId).toBe('b2')
    expect(batch.records.map((r) => r.name)).toEqual(['a.png', 'clip.mp4'])

    const db = await openShareDB()
    const count = await new Promise((resolve) => {
      const req = db.transaction(SHARE_STORE).objectStore(SHARE_STORE).count()
      req.onsuccess = () => resolve(req.result)
    })
    db.close()
    expect(count).toBe(3) // 过期 1 条已清理

    await clearShareBatch('b2')
    expect(await loadLatestShareBatch(now)).toBeNull()
  })

  it('暂存记录还原为带文件名的 File 对象（或兼容回退）', () => {
    const blob = new Blob(['image-bytes'], { type: 'image/png' })
    const file = shareRecordToFile({ blob, name: 'sea.png', type: 'image/png', addedAt: 100 })
    expect(file.name).toBe('sea.png')
    expect(file.type).toBe('image/png')
    expect(file.size).toBe(11)
  })
})
