import { VIDEO_STORE } from '../constants'
import { getVideoDB } from './videoDb'
import { emitMediaChanged } from '@/services/events/publish'

/** 视频仓储：仅操作 dilidili-videos 的 videos 表，与图片仓储完全隔离 */
export const videoRepo = {
  async allVideos() {
    return (await getVideoDB()).getAll(VIDEO_STORE)
  },
  async getVideo(id) {
    return (await getVideoDB()).get(VIDEO_STORE, id)
  },
  async getVideosByHash(hash) {
    return (await getVideoDB()).getAllFromIndex(VIDEO_STORE, 'hash', hash)
  },
  async addVideo(record) {
    const id = await (await getVideoDB()).add(VIDEO_STORE, record)
    emitMediaChanged({ mediaType: 'video', action: 'add', id })
    return id
  },
  async putVideo(record) {
    await (await getVideoDB()).put(VIDEO_STORE, record)
    emitMediaChanged({ mediaType: 'video', action: 'update', id: record?.id ?? null })
  },
  async deleteVideo(id) {
    await (await getVideoDB()).delete(VIDEO_STORE, id)
    emitMediaChanged({ mediaType: 'video', action: 'delete', id })
  },
  /** 记录一次视频浏览：同步 viewCount/lastViewedAt（与主库 events 事件配合使用） */
  async bumpVideoView(id, { createdAt = Date.now() } = {}) {
    const d = await getVideoDB()
    const tx = d.transaction(VIDEO_STORE, 'readwrite')
    const rec = await tx.store.get(id)
    if (rec) {
      rec.viewCount = (rec.viewCount || 0) + 1
      rec.lastViewedAt = createdAt
      await tx.store.put(rec)
    }
    await tx.done
  },
  /** 单事务清空并覆盖视频表（备份恢复使用） */
  async replaceAllVideos(videos = []) {
    const d = await getVideoDB()
    const tx = d.transaction(VIDEO_STORE, 'readwrite')
    await tx.store.clear()
    for (const video of videos || []) await tx.store.put(video)
    await tx.done
    emitMediaChanged({ mediaType: 'video', action: 'replace-all', count: videos?.length || 0 })
  },
  /** 清空视频表（供测试与显式重置使用） */
  async clearVideos() {
    await (await getVideoDB()).clear(VIDEO_STORE)
  },
}
