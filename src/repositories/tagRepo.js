import { getDB } from './idb'
import { emitTagsChanged } from '@/services/events/publish'

/** 标签仓储：tags、imageTags 及跨两表事务（删除/合并/批量打标） */
export const tagRepo = {
  async allTags() {
    return (await getDB()).getAll('tags')
  },
  async addTag(tag) {
    const id = await (await getDB()).add('tags', tag)
    emitTagsChanged({ action: 'add', id })
    return id
  },
  async putTag(tag) {
    await (await getDB()).put('tags', tag)
    emitTagsChanged({ action: 'update', id: tag?.id ?? null })
  },
  async deleteTag(id) {
    const d = await getDB()
    const tx = d.transaction(['tags', 'imageTags'], 'readwrite')
    await tx.objectStore('tags').delete(id)
    const idx = tx.objectStore('imageTags').index('tagId')
    for (const rel of await idx.getAll(id)) {
      await tx.objectStore('imageTags').delete([rel.imageId, rel.tagId])
    }
    await tx.done
    emitTagsChanged({ action: 'delete', id })
  },
  /** 将 sourceTagId 的图片关联迁移到 targetTagId 并删除源标签，同一事务完成 */
  async mergeTags(sourceTagId, targetTagId) {
    if (sourceTagId === targetTagId) throw new Error('不能合并到自身')
    const d = await getDB()
    const tx = d.transaction(['tags', 'imageTags'], 'readwrite')
    const tagStore = tx.objectStore('tags')
    const target = await tagStore.get(targetTagId)
    if (!target) {
      await tx.done
      throw new Error('目标标签不存在')
    }
    const relStore = tx.objectStore('imageTags')
    const rels = await relStore.index('tagId').getAll(sourceTagId)
    for (const rel of rels) {
      const nextKey = [rel.imageId, targetTagId]
      if (!(await relStore.get(nextKey))) {
        await relStore.put({ imageId: rel.imageId, tagId: targetTagId, source: rel.source || 'manual' })
      }
      await relStore.delete([rel.imageId, sourceTagId])
    }
    await tagStore.delete(sourceTagId)
    await tx.done
    emitTagsChanged({ action: 'merge', sourceId: sourceTagId, targetId: targetTagId })
    return { moved: rels.length }
  },
  async allImageTags() {
    return (await getDB()).getAll('imageTags')
  },
  async tagsOfImage(imageId) {
    const d = await getDB()
    const rows = await d.getAllFromIndex('imageTags', 'imageId', imageId)
    return rows.map((r) => r.tagId)
  },
  async imagesOfTag(tagId) {
    const d = await getDB()
    const rows = await d.getAllFromIndex('imageTags', 'tagId', tagId)
    return rows.map((r) => r.imageId)
  },
  async setImageTags(imageId, tagIds) {
    const d = await getDB()
    const tx = d.transaction('imageTags', 'readwrite')
    const store = tx.objectStore('imageTags')
    const existing = await store.index('imageId').getAllKeys(imageId)
    const wanted = new Set(tagIds)
    const existingIds = new Set(existing.map((key) => key[1]))
    for (const key of existing) {
      if (!wanted.has(key[1])) await store.delete(key)
    }
    for (const tagId of wanted) {
      if (!existingIds.has(tagId)) await store.put({ imageId, tagId, source: 'manual' })
    }
    await tx.done
    emitTagsChanged({ action: 'set-tags', id: imageId, tagIds: [...wanted] })
  },
  /**
   * 批量添加/移除同一标签：单事务完成，返回实际发生变化的图片及其最新标签集合，
   * 供检索索引增量更新，避免 N 次事务与全量重建。
   */
  async setImageTagsBatch(ids, tagId, add) {
    const d = await getDB()
    const tx = d.transaction('imageTags', 'readwrite')
    const store = tx.objectStore('imageTags')
    const index = store.index('imageId')
    const changes = []
    for (const imageId of ids) {
      const keys = await index.getAllKeys(imageId)
      const has = keys.some((key) => key[1] === tagId)
      if (add && !has) {
        await store.put({ imageId, tagId, source: 'manual' })
        const after = await index.getAllKeys(imageId)
        changes.push({ imageId, tagIds: after.map((key) => key[1]) })
      } else if (!add && has) {
        await store.delete([imageId, tagId])
        const after = await index.getAllKeys(imageId)
        changes.push({ imageId, tagIds: after.map((key) => key[1]) })
      }
    }
    await tx.done
    emitTagsChanged({ action: 'batch-tags', ids: [...ids], tagId, add: !!add })
    return changes
  },
  /** 标签使用次数统计（供标签页/设置页展示，视图不再直连 IndexedDB） */
  async countTagUsage() {
    const rows = await (await getDB()).getAll('imageTags')
    const counts = {}
    for (const row of rows) counts[row.tagId] = (counts[row.tagId] || 0) + 1
    return counts
  },
}
