import { defineStore } from 'pinia'
import { ref } from 'vue'
import { importFiles } from '@/services/importer'
import { invalidateSettingsCache } from '@/services/recommender'
import { prepareIndex, rebuildIndex, search, setupSearchProjection } from '@/services/search'
import { recordMediaEvent } from '@/services/media/mediaEvents'
import { videoFeedKey } from '@/services/media/feedKeys'
import { videoRepo } from '@/video/services/videoRepo'
import { subscribeDomainEvent } from '@/services/events/domainEvents'
import { startTabSync } from '@/services/events/tabSync'
import { withWriteLock, WRITE_LOCKS } from '@/services/events/criticalSection'
import { createFeedDomain } from './app/feedDomain'
import { createMediaDomain } from './app/mediaDomain'
import { createTagDomain } from './app/tagDomain'
import { createRuntimeDomain } from './app/runtimeDomain'

/**
 * 应用状态外观（S7 分层后）：
 * - 内部拆分为刷图队列 / 媒体库 / 标签 / 运行时维护四个领域模块
 * - 外观仅负责跨域编排（导入→索引→队列）、初始化、跨标签页同步，并保持既有公开 API 不变
 */
export const useAppStore = defineStore('app', () => {
  const initialized = ref(false)
  const pendingSearch = ref(null) // { tagIds }，由标签页设置，LibraryView 挂载时消费
  // 外部媒体（视频）有效键：FeedView 加载视频库后同步，用于混合 pendingFeed 校验
  const externalFeedKeys = ref([])

  let initPromise = null
  let crossTabSetup = false
  let _crossTabUnsub = null
  let remoteSyncQueue = Promise.resolve()
  let media = null

  /** 当前全部有效媒体键（图片数字 id + 视频 `v:<id>`），供混合队列清理与分段补货过滤 */
  async function liveFeedIdSet() {
    const set = new Set((media?.images.value || []).map((i) => i.id))
    try {
      const videos = await videoRepo.allVideos()
      for (const video of videos) {
        if (video && !video.isDeleted) set.add(videoFeedKey(video.id))
      }
    } catch {
      /* 视频库暂不可用时仅按图片集合处理 */
    }
    return set
  }

  function liveFeedIdSetSync() {
    const set = new Set((media?.images.value || []).map((i) => i.id))
    for (const key of externalFeedKeys.value) set.add(key)
    return set
  }

  // ---------- 领域模块组合 ----------
  const feedDomain = createFeedDomain({
    getLiveFeedIds: liveFeedIdSet,
    getLiveIdsSync: liveFeedIdSetSync,
    getFallbackIds: () => (media?.images.value || []).map((i) => i.id),
  })

  /** 删除/恢复媒体后同步当前刷图队列，避免切到已删除项 */
  async function syncBag() {
    feedDomain.bumpEpoch()
    const live = await liveFeedIdSet()
    feedDomain.bag.value?.removeDeleted([...live])
  }

  media = createMediaDomain({
    maybeRefreshFeed: () => feedDomain.maybeRefreshFeed(),
    syncBag,
  })
  const tagDomain = createTagDomain()
  const runtime = createRuntimeDomain({ images: media.images, loading: media.loading })

  // ---------- 初始化 / 恢复后重载 ----------
  /** 跨标签页远端变更：按事件类型顺序刷新本标签页状态（载荷仅含 ID/动作，按需读仓储） */
  function enqueueRemoteSync(ev) {
    remoteSyncQueue = remoteSyncQueue
      .catch(() => undefined)
      .then(async () => {
        if (ev.type === 'media:changed') {
          if (ev.mediaType && ev.mediaType !== 'image') return
          await media.loadImages()
          await media.loadTrash().catch(() => undefined)
          await syncBag()
          const live = await liveFeedIdSet()
          if (initialized.value && feedDomain.feed.value.some((id) => !live.has(id))) {
            await feedDomain.resetFeed(feedDomain.feedMode.value)
          }
        } else if (ev.type === 'tags:changed') {
          await tagDomain.loadTags()
        } else if (ev.type === 'library:reloaded') {
          await reloadAfterRestore()
        } else if (ev.type === 'settings:changed') {
          invalidateSettingsCache()
        }
      })
      .catch(() => undefined)
    return remoteSyncQueue
  }

  /** 启动领域事件订阅：检索投影 + 跨标签页同步（仅初始化一次） */
  function setupCrossTabSync() {
    if (crossTabSetup) return
    crossTabSetup = true
    setupSearchProjection()
    startTabSync()
    _crossTabUnsub = subscribeDomainEvent('*', (ev) => {
      if (!ev?.remote) return
      enqueueRemoteSync(ev)
    })
  }

  async function initialize() {
    if (initialized.value) return
    if (initPromise) return initPromise
    initPromise = (async () => {
      await Promise.all([media.loadImages(), tagDomain.loadTags(), prepareIndex()])
      setupCrossTabSync()
      initialized.value = true
      // 后台把旧版派生图按原图重生成，不阻塞首屏
      runtime.upgradeLegacyAssets()
      runtime.runMaintenance()
    })()
    try {
      await initPromise
    } finally {
      initPromise = null
    }
  }

  /** 备份恢复后的统一重载入口：刷新内存列表、重建索引、重置刷图队列 */
  async function reloadAfterRestore() {
    await Promise.all([media.loadImages(), tagDomain.loadTags()])
    await rebuildIndex()
    await feedDomain.resetFeed()
    runtime.upgradeLegacyAssets()
  }

  /** 导入编排（跨媒体库/索引/刷车队列）：Web Lock 串行化，防止多标签页并发写库 */
  async function importPicked(files, hooks = {}) {
    media.loading.value = true
    try {
      return await withWriteLock(WRITE_LOCKS.IMAGE_IMPORT, async () => {
        const result = await importFiles(files, hooks)
        await media.loadImages()
        await rebuildIndex()
        await feedDomain.resetFeed()
        runtime.upgradeLegacyAssets()
        return result
      })
    } finally {
      media.loading.value = false
    }
  }

  // ---------- 行为事件 / 指标 ----------
  async function recordEvent(ev) {
    await recordMediaEvent({ ...ev, createdAt: Date.now() })
    if (ev.type === 'view' || ev.type === 'skip') {
      let tagIds = null
      try {
        tagIds = await media.tagsForImage(ev.imageId)
      } catch {
        /* 标签读取失败仅跳过同类连续统计 */
      }
      feedDomain.applyBrowseMetrics(ev, tagIds)
    }
    feedDomain.maybeRefreshFeed().catch(() => undefined)
  }

  // ---------- 检索 / 外部媒体键 ----------
  async function searchImages(filters) {
    return search(filters)
  }

  /** 标签页跳转图库：预选标签，LibraryView 挂载时消费 */
  function startSearchWith(tagIds = []) {
    pendingSearch.value = { tagIds: [...tagIds] }
  }

  function consumePendingSearch() {
    const p = pendingSearch.value
    pendingSearch.value = null
    return p
  }

  /** 同步外部媒体（视频）有效键，供混合结果集进入刷图时过滤失效项 */
  function syncExternalFeedKeys(keys = []) {
    externalFeedKeys.value = Array.isArray(keys) ? [...keys] : []
  }

  return {
    // 状态（保持原公开字段）
    images: media.images,
    trash: media.trash,
    tags: tagDomain.tags,
    feed: feedDomain.feed,
    feedMode: feedDomain.feedMode,
    bag: feedDomain.bag,
    loading: media.loading,
    initialized,
    pendingFeed: feedDomain.pendingFeed,
    pendingSearch,
    externalFeedKeys,
    persistState: runtime.persistState,
    roundMetrics: feedDomain.roundMetrics,
    // 初始化 / 媒体库
    initialize,
    loadImages: media.loadImages,
    loadTrash: media.loadTrash,
    reloadAfterRestore,
    importPicked,
    confirmCaption: media.confirmCaption,
    toggleFavorite: media.toggleFavorite,
    setFavoriteMany: media.setFavoriteMany,
    softDelete: media.softDelete,
    softDeleteMany: media.softDeleteMany,
    restoreImage: media.restoreImage,
    purgeImage: media.purgeImage,
    purgeMany: media.purgeMany,
    updateSource: media.updateSource,
    setImageTags: media.setImageTags,
    tagsForImage: media.tagsForImage,
    // 标签
    loadTags: tagDomain.loadTags,
    getTagCounts: tagDomain.getTagCounts,
    createTag: tagDomain.createTag,
    updateTag: tagDomain.updateTag,
    deleteTag: tagDomain.deleteTag,
    mergeTags: tagDomain.mergeTags,
    applyTagMany: tagDomain.applyTagMany,
    // 运行时 / 持久化 / 维护
    ensurePersistentStorage: runtime.ensurePersistentStorage,
    refreshPersistState: runtime.refreshPersistState,
    upgradeLegacyAssets: runtime.upgradeLegacyAssets,
    // 检索 / 事件 / 刷图队列
    searchImages,
    recordEvent,
    resetRoundMetrics: feedDomain.resetRoundMetrics,
    resetFeed: feedDomain.resetFeed,
    nextImage: feedDomain.nextImage,
    maybeRefreshFeed: feedDomain.maybeRefreshFeed,
    startFeedFrom: feedDomain.startFeedFrom,
    startSearchWith,
    syncExternalFeedKeys,
    consumePendingSearch,
    consumePendingFeed: feedDomain.consumePendingFeed,
  }
})
