import { getDB } from './idb'

/** 媒体库仓储：images 及其与事件/标签在同一事务内的复合写入 */
export const mediaRepo = {
  async allImages() {
    return (await getDB()).getAll('images')
  },
  async getImage(id) {
    return (await getDB()).get('images', id)
  },
  async getImageByHash(hash) {
    return (await getDB()).getFromIndex('images', 'hash', hash)
  },
  async getImagesByHash(hash) {
    return (await getDB()).getAllFromIndex('images', 'hash', hash)
  },
  async addImage(image) {
    return (await getDB()).add('images', image)
  },
  async putImage(image) {
    await (await getDB()).put('images', image)
  },
  async deleteImage(id) {
    await (await getDB()).delete('images', id)
  },
  /** 彻底删除图片：元数据、标签关联与浏览事件在同一事务内移除，避免半完成状态 */
  async deleteImageCompletely(imageId) {
    const d = await getDB()
    const tx = d.transaction(['images', 'imageTags', 'events'], 'readwrite')
    const relKeys = await tx.objectStore('imageTags').index('imageId').getAllKeys(imageId)
    for (const key of relKeys) await tx.objectStore('imageTags').delete(key)
    const evKeys = await tx.objectStore('events').index('imageId').getAllKeys(imageId)
    for (const key of evKeys) await tx.objectStore('events').delete(key)
    await tx.objectStore('images').delete(imageId)
    await tx.done
  },
  /** 批量软删除到回收站：单事务更新全部图片，返回更新后的记录供索引同步 */
  async softDeleteMany(ids, deletedAt) {
    const d = await getDB()
    const tx = d.transaction('images', 'readwrite')
    const store = tx.objectStore('images')
    const updated = []
    for (const id of ids) {
      const img = await store.get(id)
      if (!img) continue
      img.isDeleted = 1
      img.deletedAt = deletedAt
      await store.put(img)
      updated.push(img)
    }
    await tx.done
    return updated
  },
  /** 收藏写入与首次收藏的 like 事件在同一事务内完成，避免重复或漏记正向反馈 */
  async setFavoriteWithEvent(id, value, now) {
    const d = await getDB()
    const tx = d.transaction(['images', 'events'], 'readwrite')
    const imgStore = tx.objectStore('images')
    const img = await imgStore.get(id)
    if (!img) {
      await tx.done
      return false
    }
    const wasFavorite = !!img.isFavorite
    img.isFavorite = value
    await imgStore.put(img)
    if (value === 1 && !wasFavorite) {
      await tx.objectStore('events').add({ imageId: id, type: 'like', createdAt: now })
    }
    await tx.done
    return true
  },
  /** 批量收藏/取消收藏：单事务写入并为首藏补 like 事件，避免批量操作 N 次事务 */
  async setFavoritesWithEvents(ids, value, now) {
    const d = await getDB()
    const tx = d.transaction(['images', 'events'], 'readwrite')
    const imgStore = tx.objectStore('images')
    const evStore = tx.objectStore('events')
    const changed = []
    for (const id of ids) {
      const img = await imgStore.get(id)
      if (!img) continue
      const wasFavorite = !!img.isFavorite
      img.isFavorite = value
      await imgStore.put(img)
      if (value === 1 && !wasFavorite) {
        await evStore.add({ imageId: id, type: 'like', createdAt: now })
      }
      changed.push(img)
    }
    await tx.done
    return changed
  },
}
