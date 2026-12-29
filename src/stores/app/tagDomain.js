// 标签领域模块（S7 拆分）：标签 CRUD / 合并 / 批量打标，与检索索引增量同步。
// 批量写入与合并使用 Web Locks 关键区串行化，避免多标签页并发覆盖。

import { ref } from 'vue'
import { db } from '@/services/db'
import {
  syncTagDeleted,
  syncTagMerged,
  syncTagRename,
  updateImageTagsBatch,
} from '@/services/search'
import { tagRepo } from '@/repositories/tagRepo'
import { withWriteLock, WRITE_LOCKS } from '@/services/events/criticalSection'

export function createTagDomain() {
  const tags = ref([])

  async function loadTags() {
    tags.value = await db.allTags()
  }

  /** 标签使用次数（视图经 store 获取，避免直连 IndexedDB） */
  async function getTagCounts() {
    return tagRepo.countTagUsage()
  }

  async function createTag(name, color = '#ff3b5c', category = '') {
    const tagName = name.trim()
    const id = await db.addTag({ name: tagName, color, category })
    await syncTagRename(id, tagName)
    await loadTags()
    return { id, name: tagName, color, category }
  }

  async function updateTag(tag) {
    await db.putTag(tag)
    await loadTags()
    await syncTagRename(tag.id, tag.name)
  }

  async function deleteTag(id) {
    await db.deleteTag(id)
    await loadTags()
    await syncTagDeleted(id)
  }

  /** 合并标签：关联迁移到目标标签、删除源标签并刷新索引 */
  async function mergeTags(sourceId, targetId) {
    return withWriteLock(WRITE_LOCKS.TAG_MERGE, async () => {
      const res = await db.mergeTags(sourceId, targetId)
      await loadTags()
      await syncTagMerged(sourceId, targetId)
      return res
    })
  }

  /** 批量添加 / 移除某个标签：单事务写入并批量同步检索索引 */
  async function applyTagMany(ids, tagId, add) {
    return withWriteLock(WRITE_LOCKS.TAG_BATCH, async () => {
      const changes = await db.setImageTagsBatch(ids, tagId, add)
      await updateImageTagsBatch(changes)
    })
  }

  return {
    tags,
    loadTags,
    getTagCounts,
    createTag,
    updateTag,
    deleteTag,
    mergeTags,
    applyTagMany,
  }
}
