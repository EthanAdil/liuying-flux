// 媒体库领域模块（S7 拆分）：图片列表/回收站、收藏、配文、标签、删除与回收。
// 仅封装图片主库领域操作；跨域编排（导入→重建索引→重置刷图队列）留在 useAppStore 外观。

import { ref } from 'vue'
import { db } from '@/services/db'
import { updateImageMeta, updateImageMetaMany, updateImageTags, updateIndex } from '@/services/search'
import { deleteFile } from '@/services/storage'
import { assetPathsOf } from '@/services/media/registry'
import { withWriteLock, WRITE_LOCKS } from '@/services/events/criticalSection'

export function createMediaDomain({ maybeRefreshFeed, syncBag } = {}) {
  const images = ref([])
  const trash = ref([])
  const loading = ref(false)
  const favoriteQueues = new Map() // 同一张图片的收藏写入串行化，避免快速连点时读写乱序

  async function loadImages() {
    images.value = (await db.allImages())
      .filter((i) => !i.isDeleted)
      .sort((a, b) => b.importedAt - a.importedAt)
  }

  /** 回收站：软删除的图片，按删除时间倒序 */
  async function loadTrash() {
    trash.value = (await db.allImages())
      .filter((i) => i.isDeleted)
      .sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0))
  }

  async function confirmCaption(id, text) {
    const img = await db.getImage(id)
    if (!img) return
    img.caption = text.trim()
    img.captionStatus = img.captionStatus === 'candidate' ? 'confirmed' : 'manual'
    await db.putImage(img)
    await updateIndex(img)
    await loadImages()
  }

  /** 串行写入收藏状态，保证快速连点时数据库最终值与界面一致 */
  function enqueueFavorite(id, value) {
    const prev = favoriteQueues.get(id) || Promise.resolve()
    const task = prev
      .catch(() => undefined)
      .then(async () => {
        await db.setFavoriteWithEvent(id, value, Date.now())
      })
    favoriteQueues.set(id, task)
    task
      .finally(() => {
        if (favoriteQueues.get(id) === task) favoriteQueues.delete(id)
      })
      .catch(() => undefined)
    return task
  }

  async function toggleFavorite(id) {
    const cached = images.value.find((i) => i.id === id)
    const next = cached ? (cached.isFavorite ? 0 : 1) : null
    // 先乐观更新内存状态，让点赞动效与图标切换在下一帧内完成，不等待 IndexedDB 往返
    if (cached) cached.isFavorite = next
    try {
      let finalValue = next
      if (next === null) {
        const img = await db.getImage(id)
        if (!img) return
        finalValue = img.isFavorite ? 0 : 1
        await enqueueFavorite(id, finalValue)
      } else {
        await enqueueFavorite(id, next)
      }
      await updateImageMeta(id, { isFavorite: finalValue })
      maybeRefreshFeed?.().catch(() => undefined)
    } catch (e) {
      await loadImages().catch(() => undefined)
      const restored = images.value.find((i) => i.id === id)
      if (restored) {
        await updateImageMeta(id, { isFavorite: restored.isFavorite }).catch(() => undefined)
      }
      throw e
    }
  }

  async function softDelete(id) {
    const img = await db.getImage(id)
    if (!img) return
    img.isDeleted = 1
    img.deletedAt = Date.now()
    await db.putImage(img)
    await updateIndex(img)
    await Promise.all([loadImages(), loadTrash()])
    await syncBag?.()
  }

  async function restoreImage(id) {
    const img = await db.getImage(id)
    if (!img) return
    img.isDeleted = 0
    delete img.deletedAt
    await db.putImage(img)
    await updateIndex(img)
    await Promise.all([loadImages(), loadTrash()])
    await syncBag?.()
  }

  /**
   * 彻底删除（单张或批量）：先逐条单事务移除元数据/标签关联/浏览事件，再一次清理 OPFS 文件
   * 与刷新列表，避免批量操作时反复重载造成界面闪烁。
   * 重复导入的图片共享同一份内容寻址文件，仅删除不再被任何记录引用的路径。
   */
  async function purgeMany(ids) {
    const list = Array.from(new Set(ids || []))
    if (!list.length) return 0
    return withWriteLock(WRITE_LOCKS.MEDIA_BATCH, async () => {
      const removed = []
      for (const id of list) {
        const img = await db.getImage(id)
        if (!img) continue
        await db.deleteImageCompletely(id)
        removed.push(img)
      }
      if (!removed.length) return 0
      const remaining = await db.allImages()
      const referenced = new Set()
      for (const row of remaining) {
        for (const path of assetPathsOf(row)) referenced.add(path)
      }
      for (const img of removed) {
        for (const path of assetPathsOf(img)) {
          if (!referenced.has(path)) await deleteFile(path)
        }
        await updateIndex({ ...img, isDeleted: 1 })
      }
      await Promise.all([loadImages(), loadTrash()])
      await syncBag?.()
      return removed.length
    })
  }

  function purgeImage(id) {
    return purgeMany([id])
  }

  /** 批量收藏 / 取消收藏：乐观更新 + 单事务写入，并与单张收藏串行化避免乱序 */
  async function setFavoriteMany(ids, value) {
    const target = new Set(ids)
    const flag = value ? 1 : 0
    for (const img of images.value) {
      if (target.has(img.id)) img.isFavorite = flag
    }
    const prev = ids.map((id) => favoriteQueues.get(id) || Promise.resolve())
    const task = Promise.all(prev.map((p) => p.catch(() => undefined))).then(() =>
      db.setFavoritesWithEvents(ids, flag, Date.now()),
    )
    for (const id of ids) favoriteQueues.set(id, task)
    task
      .finally(() => {
        for (const id of ids) {
          if (favoriteQueues.get(id) === task) favoriteQueues.delete(id)
        }
      })
      .catch(() => undefined)
    try {
      const changed = await task
      const patches = (changed || []).map((img) => [img.id, { isFavorite: img.isFavorite }])
      if (patches.length) await updateImageMetaMany(patches)
      maybeRefreshFeed?.().catch(() => undefined)
    } catch (e) {
      await loadImages().catch(() => undefined)
      const patches = ids
        .map((id) => images.value.find((img) => img.id === id))
        .filter(Boolean)
        .map((img) => [img.id, { isFavorite: img.isFavorite }])
      if (patches.length) await updateImageMetaMany(patches).catch(() => undefined)
      throw e
    }
  }

  /** 批量软删除到回收站：单事务更新并同步检索索引 */
  async function softDeleteMany(ids) {
    return withWriteLock(WRITE_LOCKS.MEDIA_BATCH, async () => {
      const updated = await db.softDeleteMany(ids, Date.now())
      await Promise.all(updated.map((img) => updateIndex(img)))
      await Promise.all([loadImages(), loadTrash()])
      await syncBag?.()
    })
  }

  /** 更新图片来源链接（用于来源筛选与后续追溯） */
  async function updateSource(id, sourceUrl) {
    const img = await db.getImage(id)
    if (!img) return
    img.sourceUrl = String(sourceUrl || '').trim()
    await db.putImage(img)
    await updateIndex(img)
    await loadImages()
  }

  async function setImageTags(imageId, tagIds) {
    await db.setImageTags(imageId, tagIds)
    await updateImageTags(imageId, tagIds)
  }

  async function tagsForImage(imageId) {
    return db.tagsOfImage(imageId)
  }

  return {
    images,
    trash,
    loading,
    loadImages,
    loadTrash,
    confirmCaption,
    toggleFavorite,
    setFavoriteMany,
    softDelete,
    softDeleteMany,
    restoreImage,
    purgeImage,
    purgeMany,
    updateSource,
    setImageTags,
    tagsForImage,
  }
}
