import { defineStore } from 'pinia'
import { ref } from 'vue'
import { db, EVENT_RETENTION_DAYS } from '@/services/db'
import { DERIVED_VERSION, importFiles, upgradeImageAssets } from '@/services/importer'
import { buildFeed, ShuffleBag } from '@/services/recommender'
import {
  prepareIndex,
  rebuildIndex,
  search,
  syncTagDeleted,
  syncTagMerged,
  syncTagRename,
  updateImageMeta,
  updateImageMetaMany,
  updateImageTags,
  updateImageTagsBatch,
  updateIndex,
} from '@/services/search'
import { deleteFile, pruneOrphanFiles, requestPersistentStorage, storagePersisted } from '@/services/storage'
import { assetPathsOf, mediaOf } from '@/services/media/registry'
import { tagRepo } from '@/repositories/tagRepo'

const FEED_MODE_KEY = 'flux.feed.mode'
const FEED_REFRESH_EVERY = 12 // 个性模式每看若干张后，用最新反馈重排未看余量
const FEED_KEEP_AHEAD = 2 // 重排时保留紧邻的 2 张，避免打断当前心流
const MAINTENANCE_INTERVAL_MS = 24 * 60 * 60 * 1000
function readFeedMode() {
  try {
    return localStorage.getItem(FEED_MODE_KEY) === 'personal' ? 'personal' : 'random'
  } catch {
    return 'random'
  }
}

function createRoundMetrics() {
  return { viewed: 0, valid: 0, skipped: 0, dwellSum: 0, dwellCount: 0, sameTagPairs: 0, pairs: 0 }
}

export const useAppStore = defineStore('app', () => {
  const images = ref([])
  const trash = ref([])
  const tags = ref([])
  const feed = ref([])
  const feedMode = ref(readFeedMode())
  const bag = ref(null)
  const loading = ref(false)
  const initialized = ref(false)
  const pendingFeed = ref(null) // { ids, startIndex }，由图库页设置，FeedView 优先消费
  const pendingSearch = ref(null) // { tagIds }，由标签页设置，LibraryView 挂载时消费
  const persistState = ref('unknown') // unknown | granted | denied | unsupported
  const roundMetrics = ref(createRoundMetrics())
  let lastEventTagIds = null
  let persistTried = false
  let initPromise = null
  let upgradePromise = null
  let maintenancePromise = null
  let feedEpoch = 0
  let feedRefreshPromise = null
  let lastFeedRefreshLen = 0
  const favoriteQueues = new Map() // 同一张图片的收藏写入串行化，避免快速连点时读写乱序

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  async function initialize() {
    if (initialized.value) return
    if (initPromise) return initPromise
    initPromise = (async () => {
      await Promise.all([loadImages(), loadTags(), prepareIndex()])
      initialized.value = true
      // 后台把旧版派生图按原图重生成，不阻塞首屏
      upgradeLegacyAssets()
      runMaintenance()
    })()
    try {
      await initPromise
    } finally {
      initPromise = null
    }
  }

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

  async function loadTags() {
    tags.value = await db.allTags()
  }

  /** 标签使用次数（视图经 store 获取，避免直连 IndexedDB） */
  async function getTagCounts() {
    return tagRepo.countTagUsage()
  }

  /** 备份恢复后的统一重载入口：刷新内存列表、重建索引、重置刷图队列 */
  async function reloadAfterRestore() {
    await Promise.all([loadImages(), loadTags()])
    await rebuildIndex()
    await resetFeed()
    upgradeLegacyAssets()
  }

  async function importPicked(files, hooks = {}) {
    loading.value = true
    try {
      const result = await importFiles(files, hooks)
      await loadImages()
      await rebuildIndex()
      await resetFeed()
      upgradeLegacyAssets()
      return result
    } finally {
      loading.value = false
    }
  }

  /** 申请持久化存储，降低 Chrome 自动清理数据的概率 */
  async function ensurePersistentStorage(force = false) {
    if (persistTried && !force) return persistState.value
    persistTried = true
    if (!navigator.storage?.persist) {
      persistState.value = 'unsupported'
      return persistState.value
    }
    const result = await requestPersistentStorage()
    persistState.value = !result.supported ? 'unsupported' : result.persisted ? 'granted' : 'denied'
    return persistState.value
  }

  /** 刷新持久化状态（设置页打开时同步真实状态） */
  async function refreshPersistState() {
    if (!navigator.storage?.persist) {
      persistState.value = 'unsupported'
      return persistState.value
    }
    if (await storagePersisted()) persistState.value = 'granted'
    else if (persistState.value !== 'denied') persistState.value = 'unknown'
    return persistState.value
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
      maybeRefreshFeed().catch(() => undefined)
    } catch (e) {
      await loadImages().catch(() => undefined)
      const restored = images.value.find((i) => i.id === id)
      if (restored) await updateImageMeta(id, { isFavorite: restored.isFavorite }).catch(() => undefined)
      throw e
    }
  }

  /** 删除/恢复图片后同步当前刷图队列，避免切到已删除图片 */
  function syncBag() {
    feedEpoch++
    bag.value?.removeDeleted(images.value.map((i) => i.id))
  }

  async function softDelete(id) {
    const img = await db.getImage(id)
    if (!img) return
    img.isDeleted = 1
    img.deletedAt = Date.now()
    await db.putImage(img)
    await updateIndex(img)
    await Promise.all([loadImages(), loadTrash()])
    syncBag()
  }

  async function restoreImage(id) {
    const img = await db.getImage(id)
    if (!img) return
    img.isDeleted = 0
    delete img.deletedAt
    await db.putImage(img)
    await updateIndex(img)
    await Promise.all([loadImages(), loadTrash()])
    syncBag()
  }

  /**
   * 后台维护（每天最多一次）：清理过期 view/skip 事件，并回收 OPFS 孤儿文件。
   * 孤儿回收跳过 24 小时内的新文件，避免误删导入中或其它标签页尚未写库的文件。
   */
  function runMaintenance() {
    if (maintenancePromise) return maintenancePromise
    maintenancePromise = (async () => {
      const now = Date.now()
      const last = await db.getSetting('maintenance.lastRunAt')
      if (typeof last === 'number' && now - last < MAINTENANCE_INTERVAL_MS) return
      await db.pruneOldViewEvents(now - EVENT_RETENTION_DAYS * 86400000)
      const all = await db.allImages()
      const referenced = new Set()
      for (const img of all) {
        for (const path of assetPathsOf(img)) referenced.add(path)
      }
      await pruneOrphanFiles(referenced, { minAgeMs: 24 * 3600 * 1000, now })
      await db.setSetting('maintenance.lastRunAt', now)
    })()
      .catch(() => undefined)
      .finally(() => {
        maintenancePromise = null
      })
    return maintenancePromise
  }

  /**
   * 彻底删除：先单事务移除元数据/标签关联/浏览事件，再清理 OPFS 文件（失败留给孤儿回收）。
   * 重复导入的图片共享同一份内容寻址文件，仅删除不再被任何记录引用的路径。
   */
  async function purgeImage(id) {
    const img = await db.getImage(id)
    if (!img) return
    await db.deleteImageCompletely(id)
    const remaining = await db.allImages()
    const referenced = new Set()
    for (const row of remaining) {
      for (const path of assetPathsOf(row)) referenced.add(path)
    }
    for (const path of assetPathsOf(img)) {
      if (!referenced.has(path)) await deleteFile(path)
    }
    await updateIndex({ ...img, isDeleted: 1 })
    await Promise.all([loadImages(), loadTrash()])
    syncBag()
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
      maybeRefreshFeed().catch(() => undefined)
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

  /**
   * 后台升级旧版派生图：逐张读取 OPFS 原图重新生成高画质缩略图并修正真实尺寸。
   * 导入进行中时自动让路；原图缺失或解码失败则标记版本，避免每次启动反复重试。
   */
  function upgradeLegacyAssets() {
    if (upgradePromise) return upgradePromise
    upgradePromise = (async () => {
      const pending = images.value.filter(
        (img) =>
          mediaOf(img).type === 'image' &&
          (img.derivedVersion || 1) < DERIVED_VERSION &&
          img.fileHandle,
      )
      for (const img of pending) {
        while (loading.value) await sleep(300)
        try {
          const patch = await upgradeImageAssets(img)
          if (!patch) continue
          const row = await db.getImage(img.id)
          if (!row) continue
          Object.assign(row, patch)
          await db.putImage(row)
          const live = images.value.find((i) => i.id === img.id)
          if (live) Object.assign(live, patch)
        } catch {
          const live = images.value.find((i) => i.id === img.id)
          if (live) live.derivedVersion = DERIVED_VERSION
          try {
            const row = await db.getImage(img.id)
            if (row) {
              row.derivedVersion = DERIVED_VERSION
              await db.putImage(row)
            }
          } catch {
            /* 数据库暂不可用时保持原状 */
          }
        }
        await sleep(80)
      }
    })()
      .catch(() => undefined)
      .finally(() => {
        upgradePromise = null
      })
    return upgradePromise
  }

  /** 批量添加 / 移除某个标签：单事务写入并批量同步检索索引 */
  async function applyTagMany(ids, tagId, add) {
    const changes = await db.setImageTagsBatch(ids, tagId, add)
    await updateImageTagsBatch(changes)
  }

  /** 批量软删除到回收站：单事务更新并同步检索索引 */
  async function softDeleteMany(ids) {
    const updated = await db.softDeleteMany(ids, Date.now())
    await Promise.all(updated.map((img) => updateIndex(img)))
    await Promise.all([loadImages(), loadTrash()])
    syncBag()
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
    const res = await db.mergeTags(sourceId, targetId)
    await loadTags()
    await syncTagMerged(sourceId, targetId)
    return res
  }

  async function setImageTags(imageId, tagIds) {
    await db.setImageTags(imageId, tagIds)
    await updateImageTags(imageId, tagIds)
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

  async function tagsForImage(imageId) {
    return db.tagsOfImage(imageId)
  }

  async function searchImages(filters) {
    return search(filters)
  }

  function resetRoundMetrics() {
    roundMetrics.value = createRoundMetrics()
    lastEventTagIds = null
  }

  async function recordEvent(ev) {
    await db.recordViewEvent({ ...ev, createdAt: Date.now() })
    if (ev.type === 'view' || ev.type === 'skip') {
      const m = roundMetrics.value
      m.viewed++
      if (ev.type === 'skip') m.skipped++
      else m.valid++
      if (typeof ev.dwellMs === 'number' && ev.dwellMs >= 0) {
        m.dwellSum += ev.dwellMs
        m.dwellCount++
      }
      try {
        const tagIds = await db.tagsOfImage(ev.imageId)
        if (lastEventTagIds !== null) {
          m.pairs++
          if (tagIds.some((tagId) => lastEventTagIds.includes(tagId))) m.sameTagPairs++
        }
        lastEventTagIds = tagIds
      } catch {
        /* 指标计算失败不影响刷图主流程 */
      }
    }
    maybeRefreshFeed().catch(() => undefined)
  }

  /**
   * 分段补货：个性模式每看若干张后，用最新行为重新打分并替换未看余量；
   * 保留紧邻的 FEED_KEEP_AHEAD 张，且异步构建期间若队列已推进则放弃本次结果，避免跳变。
   */
  async function maybeRefreshFeed() {
    if (feedMode.value !== 'personal' || !initialized.value) return false
    if (feedRefreshPromise) return false
    const bagRef = bag.value
    if (!bagRef) return false
    if (feed.value.length - lastFeedRefreshLen < FEED_REFRESH_EVERY) return false
    const remaining = bagRef.remaining()
    if (remaining.length <= FEED_KEEP_AHEAD + 1) return false

    const epoch = feedEpoch
    const keep = remaining.slice(0, FEED_KEEP_AHEAD)
    const rerankIds = remaining.slice(FEED_KEEP_AHEAD)
    feedRefreshPromise = (async () => {
      try {
        const fresh = await buildFeed('personal', { onlyIds: rerankIds })
        if (epoch !== feedEpoch || bag.value !== bagRef) return false
        const live = new Set(images.value.map((i) => i.id))
        const seen = new Set()
        const nextQueue = [...keep, ...fresh].filter((id) => {
          if (!live.has(id) || seen.has(id)) return false
          seen.add(id)
          return true
        })
        bagRef.replaceRemaining(nextQueue)
        lastFeedRefreshLen = feed.value.length
        return true
      } catch {
        return false
      } finally {
        feedRefreshPromise = null
      }
    })()
    return feedRefreshPromise
  }

  async function resetFeed(mode = feedMode.value) {
    feedMode.value = mode
    try {
      localStorage.setItem(FEED_MODE_KEY, mode === 'personal' ? 'personal' : 'random')
    } catch {
      /* 忽略隐私模式下的存储失败 */
    }
    const epoch = ++feedEpoch
    lastFeedRefreshLen = 0
    resetRoundMetrics()
    const ids = await buildFeed(mode)
    if (epoch !== feedEpoch) return
    // 个性模式需保留打分排序（保序队列）；随机模式仍由 ShuffleBag 洗牌
    bag.value = new ShuffleBag(ids.length ? ids : images.value.map((i) => i.id), {
      ordered: mode === 'personal',
    })
    feed.value = []
  }

  function nextImage() {
    feedEpoch++
    const id = bag.value?.next()
    if (id !== undefined) feed.value.push(id)
    return id
  }

  /** 从指定结果集开始刷图；FeedView 挂载时优先消费 */
  function startFeedFrom(ids, startIndex = 0) {
    pendingFeed.value = { ids: [...ids], startIndex }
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

  /** FeedView 消费 pending：过滤已失效/已删除 ID，按结果集原顺序返回所选 ID，无则 null */
  function consumePendingFeed() {
    const p = pendingFeed.value
    if (!p) return null
    pendingFeed.value = null
    const live = new Set(images.value.map((i) => i.id))
    const originalIds = Array.isArray(p.ids) ? [...p.ids] : []
    const ids = originalIds.filter((id) => live.has(id))
    if (!ids.length) return null
    const requested = originalIds[p.startIndex]
    let targetId = live.has(requested) ? requested : null
    if (targetId == null) {
      targetId =
        originalIds.slice(p.startIndex + 1).find((id) => live.has(id)) ??
        [...originalIds.slice(0, p.startIndex)].reverse().find((id) => live.has(id))
    }
    const startIndex = Math.max(0, ids.indexOf(targetId))
    feedEpoch++
    resetRoundMetrics()
    // 必须保序：若走洗牌袋，startIndex 会指向随机图片而非用户点击的那张
    bag.value = new ShuffleBag(ids, { ordered: true })
    feed.value = []
    let first = null
    for (let i = 0; i <= startIndex; i++) {
      first = bag.value.next()
      if (first !== undefined) feed.value.push(first)
    }
    lastFeedRefreshLen = feed.value.length
    return first ?? null
  }

  return {
    images, trash, tags, feed, feedMode, bag, loading, initialized, pendingFeed, pendingSearch, persistState, roundMetrics,
    initialize, loadImages, loadTrash, loadTags, getTagCounts, reloadAfterRestore, importPicked, confirmCaption,
    toggleFavorite, setFavoriteMany, applyTagMany, softDelete, softDeleteMany,
    restoreImage, purgeImage, ensurePersistentStorage, refreshPersistState, upgradeLegacyAssets,
    createTag, updateTag, deleteTag, mergeTags, updateSource,
    setImageTags, tagsForImage, searchImages, recordEvent, resetRoundMetrics, resetFeed, nextImage, maybeRefreshFeed,
    startFeedFrom, startSearchWith, consumePendingSearch, consumePendingFeed,
  }
})
