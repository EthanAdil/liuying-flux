// 刷图队列领域模块（S7 拆分）：从 app store 抽离队列、模式、分段补货与轮次指标。
// 仅负责刷图编排，不直接访问 IndexedDB；媒体解析/仓储读取通过外部依赖注入。

import { ref } from 'vue'
import { buildFeed, ShuffleBag } from '@/services/recommender'

export const FEED_MODE_KEY = 'flux.feed.mode'
export const FEED_REFRESH_EVERY = 12 // 个性模式每看若干项后，用最新反馈重排未看余量
export const FEED_KEEP_AHEAD = 2 // 重排时保留紧邻的 2 项，避免打断当前心流

export function readFeedMode() {
  try {
    return localStorage.getItem(FEED_MODE_KEY) === 'personal' ? 'personal' : 'random'
  } catch {
    return 'random'
  }
}

export function createRoundMetrics() {
  return {
    viewed: 0,
    valid: 0,
    skipped: 0,
    dwellSum: 0,
    dwellCount: 0,
    sameTagPairs: 0,
    pairs: 0,
    videoPlays: 0,
    videoCompletes: 0,
  }
}

/**
 * @param {Object} deps
 * @param {() => Promise<Set<any>>} deps.getLiveFeedIds 异步获取全部有效媒体键（图片 + 视频）
 * @param {() => Set<any>} deps.getLiveIdsSync 同步获取有效媒体键（用于 pendingFeed 消费）
 * @param {() => any[]} deps.getFallbackIds 队列为空时回退的图片 id
 */
export function createFeedDomain({ getLiveFeedIds, getLiveIdsSync, getFallbackIds } = {}) {
  const feed = ref([])
  const feedMode = ref(readFeedMode())
  const bag = ref(null)
  const pendingFeed = ref(null) // { ids, startIndex }，由图库页设置，FeedView 优先消费
  const roundMetrics = ref(createRoundMetrics())

  let lastEventTagIds = null
  let feedEpoch = 0
  let feedRefreshPromise = null
  let lastFeedRefreshLen = 0

  function bumpEpoch() {
    feedEpoch++
  }

  function resetRoundMetrics() {
    roundMetrics.value = createRoundMetrics()
    lastEventTagIds = null
  }

  /**
   * 将一条浏览事件计入本轮体感指标（含视频播放/完播计数与同类连续率）。
   * tagIds 为 null 表示标签读取失败：仅计基础指标，不更新同类连续统计。
   */
  function applyBrowseMetrics(ev, tagIds = []) {
    const m = roundMetrics.value
    m.viewed++
    if (ev.type === 'skip') m.skipped++
    else m.valid++
    if (ev.mediaType === 'video') {
      m.videoPlays++
      if (ev.completed) m.videoCompletes++
    }
    if (typeof ev.dwellMs === 'number' && ev.dwellMs >= 0) {
      m.dwellSum += ev.dwellMs
      m.dwellCount++
    }
    if (!Array.isArray(tagIds)) return
    if (lastEventTagIds !== null) {
      m.pairs++
      if (tagIds.some((tagId) => lastEventTagIds.includes(tagId))) m.sameTagPairs++
    }
    lastEventTagIds = tagIds
  }

  /**
   * 分段补货：个性模式每看若干项后，用最新行为重新打分并替换未看余量；
   * 保留紧邻的 FEED_KEEP_AHEAD 项，且异步构建期间若队列已推进则放弃本次结果，避免跳变。
   */
  async function maybeRefreshFeed() {
    if (feedMode.value !== 'personal') return false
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
        const live = getLiveFeedIds ? await getLiveFeedIds() : new Set()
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
    const fallback = getFallbackIds ? getFallbackIds() : []
    // 个性模式需保留打分排序（保序队列）；随机模式仍由 ShuffleBag 洗牌
    bag.value = new ShuffleBag(ids.length ? ids : fallback, {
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

  /** 从指定结果集开始刷图（支持混合图片/视频键）；FeedView 挂载时优先消费 */
  function startFeedFrom(ids, startIndex = 0) {
    pendingFeed.value = { ids: [...ids], startIndex }
  }

  /** FeedView 消费 pending：过滤已失效/已删除 ID，按结果集原顺序返回所选 ID，无则 null */
  function consumePendingFeed() {
    const p = pendingFeed.value
    if (!p) return null
    pendingFeed.value = null
    const live =
      (getLiveIdsSync && getLiveIdsSync()) || new Set(getFallbackIds ? getFallbackIds() : [])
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
    // 必须保序：若走洗牌袋，startIndex 会指向随机项而非用户点击的那项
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
    feed,
    feedMode,
    bag,
    pendingFeed,
    roundMetrics,
    bumpEpoch,
    resetRoundMetrics,
    applyBrowseMetrics,
    maybeRefreshFeed,
    resetFeed,
    nextImage,
    startFeedFrom,
    consumePendingFeed,
  }
}
