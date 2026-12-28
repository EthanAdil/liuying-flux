import { db, getDB } from './db'

export const INSIGHTS_DAYS = 7

/**
 * 计算最近 N 天的浏览体感指标（不读取全量事件，只按 createdAt 索引读取窗口内记录）：
 * - 有效浏览张数、平均停留、快速划走比例
 * - 同类连续率：相邻两条浏览事件共享至少一个标签的比例
 * 已删除（回收站）图片的事件不计入。
 */
export async function computeBrowseInsights({ days = INSIGHTS_DAYS, now = Date.now() } = {}) {
  const since = now - days * 86400000
  const database = await getDB()
  const [events, images, rels] = await Promise.all([
    db.eventsSince(since),
    db.allImages(),
    database.getAll('imageTags'),
  ])
  const liveIds = new Set(images.filter((img) => !img.isDeleted).map((img) => img.id))
  const tagsByImage = new Map()
  for (const rel of rels) {
    if (!tagsByImage.has(rel.imageId)) tagsByImage.set(rel.imageId, [])
    tagsByImage.get(rel.imageId).push(rel.tagId)
  }
  const ordered = events
    .filter((ev) => (ev.type === 'view' || ev.type === 'skip') && liveIds.has(ev.imageId))
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))

  let views = 0
  let skips = 0
  let fastSkips = 0
  let dwellSum = 0
  let dwellCount = 0
  let sameTagPairs = 0
  let pairs = 0
  let prevTags = null

  for (const ev of ordered) {
    if (ev.type === 'skip') {
      skips++
      if ((ev.dwellMs || 0) < 1000) fastSkips++
    } else {
      views++
    }
    if (typeof ev.dwellMs === 'number' && Number.isFinite(ev.dwellMs)) {
      dwellSum += ev.dwellMs
      dwellCount++
    }
    const tags = tagsByImage.get(ev.imageId) || []
    if (prevTags !== null) {
      pairs++
      if (tags.some((tagId) => prevTags.includes(tagId))) sameTagPairs++
    }
    prevTags = tags
  }

  return {
    days,
    sampleSize: views + skips,
    views,
    skips,
    fastSkips,
    fastSkipRate: views + skips ? fastSkips / (views + skips) : 0,
    avgDwellMs: dwellCount ? dwellSum / dwellCount : 0,
    sameTagRate: pairs ? sameTagPairs / pairs : 0,
    pairs,
  }
}
