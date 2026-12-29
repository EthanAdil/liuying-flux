// 图库批量选择 composable（S7 视图逻辑抽取）：选择模式、收藏/标签/删除批量操作。
// 批量选择仅作用于图片（视频管理在视频详情页完成），避免把 v:<id> 键传入图片批量写事务。

import { computed, ref } from 'vue'
import { isVideoFeedKey } from '@/services/media/feedKeys'

export function useLibrarySelection({ store, show, results, resetPaging, schedule } = {}) {
  const selecting = ref(false)
  const selectedIds = ref([])
  const selectedSet = computed(() => new Set(selectedIds.value))
  const selectableIds = computed(() =>
    (results?.value || []).filter((item) => !isVideoFeedKey(item.id)).map((item) => item.id),
  )
  const allSelected = computed(
    () =>
      selectableIds.value.length > 0 &&
      selectableIds.value.every((id) => selectedIds.value.includes(id)),
  )
  const confirmBatchDelete = ref(false)
  const batchAllFav = computed(() => {
    const selected = store.images.filter((i) => selectedSet.value.has(i.id))
    return selected.length > 0 && selected.every((i) => i.isFavorite)
  })
  const showBatchTags = ref(false)
  const batchTagIds = ref([])

  function toggleSelectMode() {
    selecting.value = !selecting.value
    selectedIds.value = []
  }

  function exitSelection() {
    selecting.value = false
    selectedIds.value = []
    showBatchTags.value = false
    confirmBatchDelete.value = false
  }

  function toggleSelect(id) {
    selectedIds.value = selectedIds.value.includes(id)
      ? selectedIds.value.filter((x) => x !== id)
      : [...selectedIds.value, id]
  }

  function selectAll() {
    selectedIds.value = allSelected.value ? [] : [...selectableIds.value]
  }

  async function batchFavorite() {
    if (!selectedIds.value.length) return
    const allFav = batchAllFav.value
    try {
      await store.setFavoriteMany(selectedIds.value, !allFav)
      show(allFav ? '已取消收藏' : '已收藏所选图片')
      schedule?.()
    } catch (e) {
      show(e instanceof Error ? e.message : '操作失败')
    }
  }

  async function openBatchTags() {
    if (!selectedIds.value.length) return
    const sets = await Promise.all(selectedIds.value.map((id) => store.tagsForImage(id)))
    batchTagIds.value = sets.length
      ? sets.reduce((acc, curr) => acc.filter((t) => curr.includes(t)))
      : []
    showBatchTags.value = true
  }

  async function toggleBatchTag(tagId) {
    const add = !batchTagIds.value.includes(tagId)
    try {
      await store.applyTagMany(selectedIds.value, tagId, add)
      batchTagIds.value = add
        ? [...batchTagIds.value, tagId]
        : batchTagIds.value.filter((t) => t !== tagId)
      schedule?.()
    } catch (e) {
      show(e instanceof Error ? e.message : '批量设置标签失败')
    }
  }

  async function batchDelete() {
    if (!selectedIds.value.length) return
    if (!confirmBatchDelete.value) {
      confirmBatchDelete.value = true
      return
    }
    const n = selectedIds.value.length
    try {
      await store.softDeleteMany(selectedIds.value)
      exitSelection()
      show(`已将 ${n} 张移入回收站`)
      schedule?.()
    } catch (e) {
      show(e instanceof Error ? e.message : '批量删除失败')
    }
  }

  // resetPaging 预留给调用方在需要时重置分页（当前批量操作不直接重置）
  void resetPaging

  return {
    selecting,
    selectedIds,
    selectedSet,
    selectableIds,
    allSelected,
    confirmBatchDelete,
    batchAllFav,
    showBatchTags,
    batchTagIds,
    toggleSelectMode,
    exitSelection,
    toggleSelect,
    selectAll,
    batchFavorite,
    openBatchTags,
    toggleBatchTag,
    batchDelete,
  }
}
