import { eventRepo } from '../repositories/eventRepo'
import { mediaRepo } from '../repositories/mediaRepo'
import { tagRepo } from '../repositories/tagRepo'
import { videoRepo } from '../video/services/videoRepo'
import { videoFeedKey } from './media/feedKeys'

export const INSIGHTS_DAYS = 7

/**
 * 计算最近 N 天的浏览体感指标（不读取全量事件，只按 createdAt 索引读取窗口内记录）：
 * - 有效浏览张数、平均停留、快速划走比例
 * - 同类连续率：相邻两条浏览事件共享至少一个标签的比例
 * - 视频播放数、完播率与平均播放时长（mediaType='video' 的 view/skip 事件）
 * 已删除（回收站）图片/视频的事件不计入。
 */
export async function computeBrowseInsights({ days = INSIGHTS_DAYS, now = Date.now() } = {}) {
  const since = now - days * 86400000
  const [events, images, rels, videos] = await Promise.all([
    eventRepo.eventsSince(since),
    mediaRepo.allImages(),
    tagRepo.allImageTags(),
    videoRepo.allVideos().catch(() => []),
  ])
  const liveIds = new Set(images.filter((img) => !img.isDeleted).map((img) => img.id))
  for (const video of videos) {
    if (video && !video.isDeleted) liveIds.add(videoFeedKey(video.id))
  }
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
  let videoPlays = 0
  let videoCompletes = 0
  let videoPlayMsSum = 0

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
    if (ev.mediaType === 'video') {
      videoPlays++
      if (ev.completed) videoCompletes++
      videoPlayMsSum += Number.isFinite(Number(ev.playMs))
        ? Number(ev.playMs)
        : Number(ev.dwellMs) || 0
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
    videoPlays,
    videoCompletes,
    videoCompleteRate: videoPlays ? videoCompletes / videoPlays : 0,
    avgVideoPlayMs: videoPlays ? videoPlayMsSum / videoPlays : 0,
  }
}

/**
 * 设置页数据概览：图片/标签/事件统计与 Top 标签分布。
 * 由服务层聚合仓储数据，视图不再直接访问 IndexedDB。
 */
export async function computeLibraryStats() {
  const [images, tags, imageTags, eventCount] = await Promise.all([
    mediaRepo.allImages(),
    tagRepo.allTags(),
    tagRepo.allImageTags(),
    eventRepo.countEvents(),
  ])
  const live = images.filter((img) => !img.isDeleted)
  const tagMap = new Map(tags.map((t) => [t.id, t]))
  const countMap = new Map()
  for (const rel of imageTags) {
    if (!tagMap.has(rel.tagId)) continue
    countMap.set(rel.tagId, (countMap.get(rel.tagId) || 0) + 1)
  }
  const dist = [...countMap.entries()]
    .map(([id, count]) => ({ ...tagMap.get(id), count }))
    .sort((a, b) => b.count - a.count)
  const stats = {
    images: live.length,
    tags: tags.length,
    events: eventCount,
    candidates: live.filter((img) => img.captionStatus === 'candidate').length,
    views: live.reduce((sum, img) => sum + (img.viewCount || 0), 0),
    favorites: live.filter((img) => img.isFavorite).length,
    usedTags: dist.length,
  }
  return { stats, tagDist: dist.slice(0, 8) }
}
