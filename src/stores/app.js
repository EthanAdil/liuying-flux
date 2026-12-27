import { defineStore } from 'pinia'
import { ref } from 'vue'
import { db } from '@/services/db'
import { DERIVED_VERSION, importFiles, upgradeImageAssets } from '@/services/importer'
import { buildFeed, ShuffleBag } from '@/services/recommender'
import { rebuildIndex, search, updateIndex } from '@/services/search'
import { deleteFile, requestPersistentStorage, storagePersisted } from '@/services/storage'

const FEED_MODE_KEY = 'flux.feed.mode'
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

  /** 彻底删除：移除元数据、标签关联、浏览事件与 OPFS 中的原图/缩略图 */
  async function purgeImage(id) {
    const img = await db.getImage(id)
    if (!img) return
    for (const path of [img.fileHandle, img.thumbSmall, img.thumbMedium]) {
      if (path) await deleteFile(path)
    }
    await db.deleteImage(id)
    await db.deleteImageRelations(id)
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
  }

  async function resetFeed(mode = feedMode.value) {
    feedMode.value = mode
    try {
      localStorage.setItem(FEED_MODE_KEY, mode === 'personal' ? 'personal' : 'random')
    } catch {
      /* 忽略隐私模式下的存储失败 */
    }
    const ids = await buildFeed(mode)
    // 个性模式需保留打分排序（保序队列）；随机模式仍由 ShuffleBag 洗牌
    bag.value = new ShuffleBag(ids.length ? ids : images.value.map((i) => i.id), {
      ordered: mode === 'personal',
    })
    feed.value = []
  }

  function nextImage() {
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
    // 必须保序：若走洗牌袋，startIndex 会指向随机图片而非用户点击的那张
    bag.value = new ShuffleBag(p.ids, { ordered: true })
    feed.value = []
    let first = null
    for (let i = 0; i <= p.startIndex; i++) {
      first = bag.value.next()
      if (first !== undefined) feed.value.push(first)
    }
    return first ?? null
  }

  return {
    images, trash, tags, feed, feedMode, loading, initialized, pendingFeed, pendingSearch, persistState,
    initialize, loadImages, loadTrash, loadTags, importPicked, confirmCaption,
    toggleFavorite, setFavoriteMany, applyTagMany, softDelete, softDeleteMany,
    restoreImage, purgeImage, ensurePersistentStorage, refreshPersistState, upgradeLegacyAssets,
    createTag, updateTag, deleteTag,
    setImageTags, tagsForImage, searchImages, recordEvent, resetFeed, nextImage,
    startFeedFrom, startSearchWith, consumePendingSearch, consumePendingFeed,
  }
})
