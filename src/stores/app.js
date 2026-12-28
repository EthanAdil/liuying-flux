import { defineStore } from 'pinia'
import { ref } from 'vue'
import { db, EVENT_RETENTION_DAYS } from '@/services/db'
import { DERIVED_VERSION, importFiles, upgradeImageAssets } from '@/services/importer'
import { buildFeed, ShuffleBag } from '@/services/recommender'
import { rebuildIndex, search, updateIndex } from '@/services/search'
import { deleteFile, pruneOrphanFiles, requestPersistentStorage, storagePersisted } from '@/services/storage'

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

export const useAppStore = defineStore('app', () => {
  const images = ref([])
  const trash = ref([])
  const tags = ref([])
  const feed = ref([])
  const feedMode = ref(readFeedMode())
  const bag = ref(null)
  const loading = ref(false)
  const initialized = ref(false)
  const pendingFeed = ref(null) // { ids, startIndex }，由检索页设置，FeedView 优先消费
  const pendingSearch = ref(null) // { tagIds }，由标签页设置，SearchView 挂载时消费
  const persistState = ref('unknown') // unknown | granted | denied | unsupported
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
      await Promise.all([loadImages(), loadTags(), rebuildIndex()])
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
      if (next === null) {
        const img = await db.getImage(id)
        if (!img) return
        await enqueueFavorite(id, img.isFavorite ? 0 : 1)
        return
      }
      await enqueueFavorite(id, next)
    } catch (e) {
      await loadImages().catch(() => undefined)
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
        for (const path of [img.fileHandle, img.thumbSmall, img.thumbMedium, img.posterPath]) {
          if (path) referenced.add(path)
        }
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

  /** 彻底删除：先单事务移除元数据/标签关联/浏览事件，再清理 OPFS 文件（失败留给孤儿回收） */
  async function purgeImage(id) {
    const img = await db.getImage(id)
    if (!img) return
    await db.deleteImageCompletely(id)
    for (const path of [img.fileHandle, img.thumbSmall, img.thumbMedium, img.posterPath]) {
      if (path) await deleteFile(path)
    }
    await updateIndex({ ...img, isDeleted: 1 })
    await Promise.all([loadImages(), loadTrash()])
    syncBag()
  }

  /** 批量收藏 / 取消收藏（同样先乐观更新，保证批量按钮动效即时响应） */
  async function setFavoriteMany(ids, value) {
    const target = new Set(ids)
    const flag = value ? 1 : 0
    for (const img of images.value) {
      if (target.has(img.id)) img.isFavorite = flag
    }
    try {
      for (const id of ids) await enqueueFavorite(id, flag)
    } catch (e) {
      await loadImages().catch(() => undefined)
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
        (img) => (img.derivedVersion || 1) < DERIVED_VERSION && img.fileHandle,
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

  /** 批量添加 / 移除某个标签 */
  async function applyTagMany(ids, tagId, add) {
    for (const id of ids) {
      const current = await db.tagsOfImage(id)
      const next = add
        ? Array.from(new Set([...current, tagId]))
        : current.filter((t) => t !== tagId)
      await db.setImageTags(id, next)
    }
  }

  /** 批量软删除到回收站 */
  async function softDeleteMany(ids) {
    for (const id of ids) {
      const img = await db.getImage(id)
      if (!img) continue
      img.isDeleted = 1
      img.deletedAt = Date.now()
      await db.putImage(img)
      await updateIndex(img)
    }
    await Promise.all([loadImages(), loadTrash()])
    syncBag()
  }

  async function createTag(name, color = '#ff3b5c', category = '') {
    const id = await db.addTag({ name: name.trim(), color, category })
    await loadTags()
    return { id, name: name.trim(), color, category }
  }

  async function updateTag(tag) {
    await db.putTag(tag)
    await loadTags()
  }

  async function deleteTag(id) {
    await db.deleteTag(id)
    await loadTags()
  }

  async function setImageTags(imageId, tagIds) {
    await db.setImageTags(imageId, tagIds)
  }

  async function tagsForImage(imageId) {
    return db.tagsOfImage(imageId)
  }

  async function searchImages(filters) {
    return search(filters)
  }

  async function recordEvent(ev) {
    await db.recordViewEvent({ ...ev, createdAt: Date.now() })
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

  /** 标签页跳转检索：预选标签，SearchView 挂载时消费 */
  function startSearchWith(tagIds = []) {
    pendingSearch.value = { tagIds: [...tagIds] }
  }

  function consumePendingSearch() {
    const p = pendingSearch.value
    pendingSearch.value = null
    return p
  }

  /** FeedView 消费 pending：按结果集原顺序返回所选 ID，无则 null */
  function consumePendingFeed() {
    const p = pendingFeed.value
    if (!p) return null
    pendingFeed.value = null
    feedEpoch++
    // 必须保序：若走洗牌袋，startIndex 会指向随机图片而非用户点击的那张
    bag.value = new ShuffleBag(p.ids, { ordered: true })
    feed.value = []
    let first = null
    for (let i = 0; i <= p.startIndex; i++) {
      first = bag.value.next()
      if (first !== undefined) feed.value.push(first)
    }
    lastFeedRefreshLen = feed.value.length
    return first ?? null
  }

  return {
    images, trash, tags, feed, feedMode, bag, loading, initialized, pendingFeed, pendingSearch, persistState,
    initialize, loadImages, loadTrash, loadTags, importPicked, confirmCaption,
    toggleFavorite, setFavoriteMany, applyTagMany, softDelete, softDeleteMany,
    restoreImage, purgeImage, ensurePersistentStorage, refreshPersistState, upgradeLegacyAssets,
    createTag, updateTag, deleteTag,
    setImageTags, tagsForImage, searchImages, recordEvent, resetFeed, nextImage, maybeRefreshFeed,
    startFeedFrom, startSearchWith, consumePendingSearch, consumePendingFeed,
  }
})
