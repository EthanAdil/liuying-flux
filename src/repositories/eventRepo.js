import { getDB } from './idb'
import { emitEventsChanged } from '@/services/events/publish'

/** 行为事件仓储：events 读写、浏览计数复合事务与过期清理 */
export const eventRepo = {
  async addEvent(event) {
    const id = await (await getDB()).add('events', event)
    emitEventsChanged({ action: 'add', type: event?.type || '' })
    return id
  },
  /** 写浏览事件并同步 viewCount/lastViewedAt，避免多次事务往返与状态不一致 */
  async recordViewEvent(event) {
    const d = await getDB()
    const tx = d.transaction(['events', 'images'], 'readwrite')
    const eventId = await tx.objectStore('events').add(event)
    const img = await tx.objectStore('images').get(event.imageId)
    if (img) {
      img.viewCount = (img.viewCount || 0) + 1
      img.lastViewedAt = event.createdAt
      await tx.objectStore('images').put(img)
    }
    await tx.done
    emitEventsChanged({ action: 'view', type: event?.type || '' })
    return eventId
  },
  async allEvents() {
    return (await getDB()).getAll('events')
  },
  /** 按 createdAt 索引读取指定时间之后的事件（推荐指标等场景避免全量读取） */
  async eventsSince(ts) {
    return (await getDB()).getAllFromIndex('events', 'createdAt', IDBKeyRange.lowerBound(ts))
  },
  async countEvents() {
    return (await getDB()).count('events')
  },
  /**
   * 清理过期的 view/skip 事件（按半衰期 7 天计，180 天前权重已低于 1e-8）。
   * like/favorite 永久保留，避免历史收藏在画像中的口径变化。
   */
  async pruneOldViewEvents(cutoff) {
    const d = await getDB()
    const tx = d.transaction('events', 'readwrite')
    const index = tx.store.index('createdAt')
    let cursor = await index.openCursor(IDBKeyRange.upperBound(cutoff))
    let removed = 0
    while (cursor) {
      const type = cursor.value?.type
      if (type === 'view' || type === 'skip') {
        await cursor.delete()
        removed++
      }
      cursor = await cursor.continue()
    }
    await tx.done
    return removed
  },
}
