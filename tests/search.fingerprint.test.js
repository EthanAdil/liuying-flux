import { beforeEach, describe, expect, it, vi } from 'vitest'
import { db, getDB } from '@/services/db'
import { rebuildIndex } from '@/services/search'

const STORES = ['images', 'tags', 'imageTags', 'events', 'settings', 'searchIndex']

async function clearAll() {
  const database = await getDB()
  const tx = database.transaction(STORES, 'readwrite')
  for (const name of STORES) await tx.objectStore(name).clear()
  await tx.done
}

beforeEach(clearAll)

describe('检索索引持久化指纹', () => {
  it('数据库配文变更未被索引同步时，重启不复用陈旧索引', async () => {
    const id = await db.addImage({
      hash: 'fingerprint-caption',
      originalName: '旧文件名.jpg',
      caption: '旧内容',
      isDeleted: 0,
      importedAt: 1,
    })
    await rebuildIndex()

    // 模拟索引同步未落盘前直接改库（例如修改配文后进程立即退出）
    const row = await db.getImage(id)
    row.caption = '新风景'
    await db.putImage(row)

    vi.resetModules()
    const search2 = await import('@/services/search')
    expect(await search2.search({ query: '新风景' })).toEqual([id])
    expect(await search2.search({ query: '旧内容' })).toEqual([])
  })

  it('图片-标签关联变化未被索引同步时，重启按指纹重建索引', async () => {
    const id = await db.addImage({
      hash: 'fingerprint-tag',
      originalName: 'tag.jpg',
      caption: '',
      isDeleted: 0,
      importedAt: 1,
    })
    await rebuildIndex()
    const tagId = await db.addTag({ name: '新标签', color: '#fff', category: '' })
    await db.setImageTags(id, [tagId])

    vi.resetModules()
    const search2 = await import('@/services/search')
    expect(await search2.search({ query: '新标签' })).toEqual([id])
  })
})
