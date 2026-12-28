import { beforeEach, describe, expect, it } from 'vitest'
import { db, getDB } from '@/services/db'
import { computeBrowseInsights } from '@/services/insights'

const STORES = ['images', 'tags', 'imageTags', 'events', 'settings', 'searchIndex']

async function clearAll() {
  const database = await getDB()
  const tx = database.transaction(STORES, 'readwrite')
  for (const name of STORES) await tx.objectStore(name).clear()
  await tx.done
}

beforeEach(clearAll)

describe('浏览体感指标', () => {
  it('统计有效浏览、平均停留、快速划走与同类连续率，并排除已删除图片', async () => {
    const now = 10_000_000_000
    const id1 = await db.addImage({ hash: 'i1', importedAt: 1, isDeleted: 0 })
    const id2 = await db.addImage({ hash: 'i2', importedAt: 2, isDeleted: 0 })
    const id4 = await db.addImage({ hash: 'i4', importedAt: 3, isDeleted: 0 })
    const id3 = await db.addImage({ hash: 'i3', importedAt: 4, isDeleted: 1 })
    const t1 = await db.addTag({ name: '同标签', color: '#fff', category: '' })
    await db.setImageTags(id1, [t1])
    await db.setImageTags(id2, [t1])
    await db.setImageTags(id3, [t1])

    const events = [
      { imageId: id1, type: 'view', dwellMs: 5000, createdAt: now - 5000 },
      { imageId: id2, type: 'skip', dwellMs: 500, createdAt: now - 4000 },
      { imageId: id4, type: 'view', dwellMs: 3000, createdAt: now - 3000 },
      { imageId: id3, type: 'view', dwellMs: 9000, createdAt: now - 2000 }, // 回收站排除
      { imageId: id1, type: 'view', dwellMs: 9000, createdAt: now - 9 * 86400000 }, // 窗口外
      { imageId: id1, type: 'like', createdAt: now - 1000 }, // 非浏览事件忽略
    ]
    for (const ev of events) await db.addEvent(ev)

    const result = await computeBrowseInsights({ days: 7, now })
    expect(result.sampleSize).toBe(3)
    expect(result.views).toBe(2)
    expect(result.skips).toBe(1)
    expect(result.fastSkips).toBe(1)
    expect(result.fastSkipRate).toBeCloseTo(1 / 3, 6)
    expect(result.avgDwellMs).toBeCloseTo((5000 + 500 + 3000) / 3, 6)
    expect(result.pairs).toBe(2)
    expect(result.sameTagRate).toBeCloseTo(0.5, 6)
  })
})
