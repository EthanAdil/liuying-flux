// 混合媒体目录：聚合主库图片与独立视频库，输出统一 feed 视图（保持两库存储隔离）。
// - 图片：id 保持数字主键，mediaType='image'
// - 视频：id 为 `v:<id>` 字符串键，mediaId 保存视频库原始数字主键，mediaType='video'

import { mediaRepo } from '@/repositories/mediaRepo'
import { videoRepo } from '@/video/services/videoRepo'
import { videoFeedKey } from './feedKeys'

export function normalizeImageMedia(record) {
  if (!record) return null
  return { ...record, mediaType: 'image', mediaId: record.id }
}

export function normalizeVideoMedia(record) {
  if (!record) return null
  return { ...record, id: videoFeedKey(record.id), mediaId: record.id, mediaType: 'video' }
}

/** 按记录类型归一为 feed 媒体；用于跨组件传递时的兜底 */
export function normalizeFeedMedia(record) {
  if (!record) return null
  return record.type === 'video' ? normalizeVideoMedia(record) : normalizeImageMedia(record)
}

/** 列出全部媒体（默认过滤软删除），用于推荐、混合流与统计 */
export async function listAllMedia({ includeDeleted = false } = {}) {
  const [images, videos] = await Promise.all([
    mediaRepo.allImages(),
    videoRepo.allVideos().catch(() => []),
  ])
  const out = []
  for (const img of images) {
    if (!img || img.type === 'video') continue
    if (!includeDeleted && img.isDeleted) continue
    out.push(normalizeImageMedia(img))
  }
  for (const video of videos) {
    if (!video) continue
    if (!includeDeleted && video.isDeleted) continue
    out.push(normalizeVideoMedia(video))
  }
  return out
}

/** 列出当前有效媒体 feed 键（图片数字 id + 视频 `v:<id>`），用于队列清理/分段补货 */
export async function listFeedIds() {
  return (await listAllMedia()).map((m) => m.id)
}
