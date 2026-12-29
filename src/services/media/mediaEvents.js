// 统一媒体行为事件写入：图片与视频共用主库 events 表，共享标签画像与推荐信号。
// 视频事件使用 `v:<id>` 作为 imageId，并同步更新视频库的浏览统计（跨库非事务，失败不影响事件已写入）。

import { eventRepo } from '@/repositories/eventRepo'
import { videoRepo } from '@/video/services/videoRepo'
import { isVideoFeedKey, videoIdFromFeedKey } from './feedKeys'

export async function recordMediaEvent(ev) {
  if (!ev) return
  const event = { ...ev, createdAt: ev.createdAt ?? Date.now() }
  if (isVideoFeedKey(event.imageId)) {
    const videoId = videoIdFromFeedKey(event.imageId)
    event.mediaType = 'video'
    await eventRepo.addEvent(event)
    if (videoId != null) {
      await videoRepo.bumpVideoView(videoId, { createdAt: event.createdAt }).catch(() => undefined)
    }
    return
  }
  await eventRepo.recordViewEvent(event)
}
