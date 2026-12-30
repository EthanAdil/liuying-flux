import { computed, ref } from 'vue'
import { getFeedReason } from '@/services/recommender'
import { isVideoFeedKey, videoIdFromFeedKey } from '@/services/media/feedKeys'
import { normalizeVideoMedia } from '@/services/media/catalog'

export function emptyVideoStats() {
  return { currentTime: 0, duration: 0, watchedMs: 0, progress: 0, completed: false }
}

/** 构造切走时的浏览事件：图片沿用 dwell/zoomed 口径；视频记录 playMs/进度/完播/快划 */
export function buildFeedLeaveEvent({ prevId, prevMedia, dwellMs = 0, zoomed = false, stats } = {}) {
  if (prevId == null) return null
  if (isVideoFeedKey(prevId) || prevMedia?.mediaType === 'video') {
    const st = stats || emptyVideoStats()
    const playMs = Math.max(0, Math.round(st.watchedMs || 0))
    const durationMs = Math.round((st.duration || 0) * 1000) || prevMedia?.durationMs || 0
    const progress = Number(Math.min(1, Math.max(0, st.progress || 0)).toFixed(3))
    const completed = !!st.completed || progress >= 0.9
    return {
      imageId: prevId,
      mediaType: 'video',
      type: playMs < 1000 && !completed ? 'skip' : 'view',
      dwellMs: playMs,
      playMs,
      durationMs,
      progress,
      completed: completed ? 1 : 0,
    }
  }
  return { imageId: prevId, type: dwellMs < 1000 ? 'skip' : 'view', dwellMs, zoomed }
}

export function buildRevisitEvent(targetId) {
  const ev = { imageId: targetId, type: 'revisit', dwellMs: 0 }
  if (isVideoFeedKey(targetId)) ev.mediaType = 'video'
  return ev
}

/**
 * 刷图控制器 composable（S7 视图逻辑抽取）：
 * 负责当前媒体解析、切图/回看、事件上报、模式切换与 pendingFeed 消费；
 * 浮层/弹层/标签加载等 UI 细节通过 hooks 回调交由视图处理。
 */
export function useFeedController({ store, videoStore, show, hooks = {} } = {}) {
  const activeId = ref(null)
  const navDir = ref('next')
  const viewSeq = ref(0)
  const videoStats = ref(emptyVideoStats())
  const enteredAt = ref(Date.now())
  const advancing = ref(false)
  let zoomSignal = false

  const activeMedia = computed(() => {
    if (activeId.value == null) return null
    if (isVideoFeedKey(activeId.value)) {
      const raw = videoStore.records.find((v) => v.id === videoIdFromFeedKey(activeId.value)) ?? null
      return raw ? normalizeVideoMedia(raw) : null
    }
    const img = store.images.find((i) => i.id === activeId.value) ?? null
    return img ? { ...img, mediaType: 'image', mediaId: img.id } : null
  })
  const total = computed(
    () => store.bag?.source?.length || store.images.length + videoStore.videos.length,
  )
  const position = computed(() => store.feed.indexOf(activeId.value ?? -1) + 1)
  const activeReason = computed(() =>
    activeId.value != null && store.feedMode === 'personal' ? getFeedReason(activeId.value) : '',
  )

  function setActive(id) {
    activeId.value = id
    viewSeq.value++
    videoStats.value = emptyVideoStats()
  }

  function markZoom() {
    zoomSignal = true
  }

  function onVideoProgress(payload) {
    videoStats.value = { ...emptyVideoStats(), ...payload }
  }

  async function advance() {
    if (advancing.value) return false
    advancing.value = true
    try {
      hooks.onBeforeSwitch?.()
      navDir.value = 'next'
      const prevId = activeId.value
      const prevMedia = activeMedia.value
      const zoomed = zoomSignal
      const dwellMs = Date.now() - enteredAt.value
      const stats = { ...videoStats.value }
      // 已生成的队列按 feed 游标前进：回看后再下滑回到原来那张，只有走到队尾才从袋中取新项
      const idx = store.feed.indexOf(prevId ?? -1)
      let next =
        idx >= 0 && idx + 1 < store.feed.length ? store.feed[idx + 1] : store.nextImage()
      if (next === undefined) {
        show?.('已经刷完一轮，重新洗牌')
        await store.resetFeed()
        next = store.nextImage()
        if (next === undefined) {
          show?.('还没有内容，去「图库」导入图片或「视频」导入视频吧')
          return false
        }
      }
      // 先切换画面，事件写入异步落盘，不阻塞切图手感
      setActive(next)
      zoomSignal = false
      enteredAt.value = Date.now()
      hooks.onSwitched?.(next)
      const leaveEvent = buildFeedLeaveEvent({ prevId, prevMedia, dwellMs, zoomed, stats })
      if (leaveEvent) store.recordEvent(leaveEvent).catch(() => undefined)
      return true
    } finally {
      advancing.value = false
    }
  }

  async function goBack() {
    if (advancing.value) return false
    hooks.onBeforeSwitch?.()
    const idx = store.feed.indexOf(activeId.value ?? -1)
    if (idx <= 0) return false
    navDir.value = 'prev'
    const targetId = store.feed[idx - 1]
    setActive(targetId)
    zoomSignal = false
    enteredAt.value = Date.now()
    hooks.onSwitched?.(targetId)
    // 回看上一项作为独立正向反馈信号
    store.recordEvent(buildRevisitEvent(targetId)).catch(() => undefined)
    return true
  }

  async function onPhotoSwipe(dir) {
    return dir === 'next' ? advance() : goBack()
  }

  async function toggleMode() {
    hooks.onBeforeSwitch?.()
    await store.resetFeed(store.feedMode === 'random' ? 'personal' : 'random')
    navDir.value = 'next'
    zoomSignal = false
    setActive(store.nextImage() ?? null)
    enteredAt.value = Date.now()
    hooks.onSwitched?.(activeId.value)
    show?.(store.feedMode === 'random' ? '随机模式' : '个性模式')
  }

  /** 优先消费检索/图库跳转的 pendingFeed；返回是否消费成功 */
  function initFromPendingOrFeed() {
    const pending = store.consumePendingFeed()
    if (pending !== null) {
      setActive(pending)
      return true
    }
    return false
  }

  return {
    activeId,
    navDir,
    viewSeq,
    videoStats,
    enteredAt,
    advancing,
    activeMedia,
    total,
    position,
    activeReason,
    setActive,
    markZoom,
    onVideoProgress,
    advance,
    goBack,
    onPhotoSwipe,
    toggleMode,
    initFromPendingOrFeed,
  }
}
