<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useTapGesture } from '@/composables/useTapGesture'
import { formatDuration } from '../media/videoMedia'
import { registerActiveVideo } from '@/services/media/snapshot'
import { createPlaybackStateMachine } from '../services/playbackState'
import {
  LONG_PRESS_RATE,
  PLAYBACK_RATES,
  formatPlaybackRate,
} from '../services/playbackRate'
import VideoIcon from './VideoIcon.vue'
import VideoRateSheet from './VideoRateSheet.vue'

/**
 * 视频播放器基础控件（独立于图片展示链路）
 * - 支持播放/暂停、进度显示与拖动 seek、时间、静音、重播、失败重试
 * - 支持静音自动起播；被浏览器策略拒绝时降级为「点击播放」，不反复重试
 * - 页面隐藏、失活或卸载时暂停并清理媒体引用
 */
const props = defineProps({
  src: { type: String, default: '' },
  poster: { type: String, default: '' },
  active: { type: Boolean, default: true },
  autoplay: { type: Boolean, default: false },
  initialMuted: { type: Boolean, default: true },
  /** 外部共享静音状态；非 null 时覆盖 initialMuted，并在切换声音时回写 */
  muted: { type: Boolean, default: null },
  loop: { type: Boolean, default: true },
  /** metadata / auto：默认 auto 提前缓冲，降低起播等待与播放中断 */
  preload: { type: String, default: 'auto' },
  tapDelay: { type: Number, default: 260 },
  /** 外部控制控件显隐（混合刷图流使用），默认 false 时由内部单击切换 */
  controlled: { type: Boolean, default: false },
  visible: { type: Boolean, default: true },
  /** 在画面上左右拖动调整进度（与上下滑切图按方向互斥） */
  dragSeek: { type: Boolean, default: false },
  /** 单击画面切换播放/暂停，并以极简提示代替大播放按钮 */
  tapToPause: { type: Boolean, default: false },
})
const emit = defineEmits(['tap', 'double-tap', 'ended', 'state', 'progress', 'update:muted'])

const LONG_PRESS_DELAY = 350

const stageEl = ref(null)
const videoEl = ref(null)
// 显式状态：idle | loading | playing | paused | ended | error
const state = ref('idle')
const isMuted = ref(props.muted == null ? props.initialMuted : props.muted)
const controlsVisible = ref(true)
const autoplayBlocked = ref(false)
const buffering = ref(false)
// 封面平滑过渡到首帧：首帧绘制完成前用封面托底，避免切视频瞬间黑屏闪烁
const firstFrameReady = ref(false)
const errorMessage = ref('')
const currentTime = ref(0)
const duration = ref(0)
const scrubbing = ref(false)
const loopInner = ref(props.loop)
const playbackRate = ref(1)
const seekingPreview = ref(null)
const rateSheetOpen = ref(false)
const longPressActive = ref(false)
const tapPauseHint = ref(false)

let tapPauseTimer = 0
let autoplayAttempted = false
let resumeOnActive = false
let gesture = null
let watchedMs = 0
let lastTime = 0
let longPressTimer = 0

const controlsShown = computed(() => (props.controlled ? props.visible : controlsVisible.value))

function emitProgress() {
  const el = videoEl.value
  if (!el) return
  const d = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : duration.value
  const ct = Number(el.currentTime) || 0
  const progress = d > 0 ? Math.min(1, Math.max(0, ct / d)) : 0
  const completed = state.value === 'ended' || (d > 0 && progress >= 0.9)
  emit('progress', {
    currentTime: ct,
    duration: d,
    watchedMs,
    progress,
    completed,
  })
}

// 播放生命周期状态机：约束迁移合法性（idle/loading/ready/playing/paused/ended/error/released）
const playbackMachine = createPlaybackStateMachine({ initial: 'idle' })

function setState(next) {
  if (state.value === next) return
  if (playbackMachine.state === 'released') playbackMachine.transition('idle')
  if (!playbackMachine.transition(next)) return
  state.value = next
  emit('state', next)
}

const playing = computed(() => state.value === 'playing')
const playIcon = computed(() => {
  if (state.value === 'ended') return 'replay'
  return playing.value ? 'pause' : 'play'
})
const bigIcon = computed(() => (state.value === 'ended' ? 'replay' : 'play'))
const showBigPlay = computed(
  () =>
    !!props.src &&
    state.value !== 'error' &&
    state.value !== 'loading' &&
    (state.value === 'paused' || state.value === 'ended' || autoplayBlocked.value),
)
const seekPct = computed(() => {
  if (!duration.value) return 0
  return Math.min(100, Math.max(0, (currentTime.value / duration.value) * 100))
})
const seekStyle = computed(() => ({ '--seek-p': `${seekPct.value.toFixed(2)}%` }))

let optimisticPaused = false

function clearTapPauseHint() {
  if (tapPauseTimer) {
    window.clearTimeout(tapPauseTimer)
    tapPauseTimer = 0
  }
  tapPauseHint.value = false
}

/** 单击确认后短暂显示半透明播放圆钮并自动淡出，醒目但不加全屏遮罩 */
function showTapPauseHint() {
  tapPauseHint.value = true
  if (tapPauseTimer) window.clearTimeout(tapPauseTimer)
  tapPauseTimer = window.setTimeout(() => {
    tapPauseTimer = 0
    tapPauseHint.value = false
  }, 1200)
}

/** 抬手即执行播放/暂停；返回是否处于暂停，供消歧窗口结束后同步提示与浮层 */
function togglePlaybackFromTap() {
  const el = videoEl.value
  if (!el || state.value === 'error') return false
  if (state.value === 'ended') {
    el.currentTime = 0
    currentTime.value = 0
    autoplayBlocked.value = false
    clearTapPauseHint()
    attemptPlay()
    return false
  }
  if (el.paused) {
    autoplayBlocked.value = false
    clearTapPauseHint()
    attemptPlay()
    return false
  }
  el.pause()
  return true
}

const tap = useTapGesture({
  delay: props.tapDelay,
  doubleTap: true,
  // 乐观动作：抬手 0ms 冻结画面，双击/滑动命中时由 onTapCancel 回滚
  onTapStart: () => {
    if (props.tapToPause) optimisticPaused = togglePlaybackFromTap()
  },
  onTapCancel: () => {
    if (!optimisticPaused) return
    optimisticPaused = false
    clearTapPauseHint()
    attemptPlay()
  },
  onTap: ({ x, y }) => {
    if (!props.controlled) controlsVisible.value = !controlsVisible.value
    let paused = null
    if (props.tapToPause) {
      paused = optimisticPaused || (!!videoEl.value && videoEl.value.paused)
      optimisticPaused = false
      if (paused) showTapPauseHint()
    }
    emit('tap', { x, y, paused })
  },
  onDoubleTap: ({ x, y }) => {
    emit('double-tap', { x, y })
  },
})

function clearLongPressTimer() {
  if (longPressTimer) {
    window.clearTimeout(longPressTimer)
    longPressTimer = 0
  }
}

/** 长按画面进入临时倍速（抖音式 2.0x 长按加速）：松手/移动/失活立即恢复原倍速 */
function startLongPressBoost() {
  const el = videoEl.value
  if (!el || !props.src || state.value === 'error') return
  if (longPressActive.value) return
  tap.cancelPending()
  longPressTimer = 0
  longPressActive.value = true
  // 已播放结束时长按视为从头以 2x 回放，松手后按用户原倍速继续播放
  if (state.value === 'ended') {
    try {
      el.currentTime = 0
    } catch {
      /* ignore */
    }
    currentTime.value = 0
  }
  try {
    el.playbackRate = LONG_PRESS_RATE
  } catch {
    /* ignore */
  }
  if (el.paused) {
    try {
      const p = el.play()
      if (p && typeof p.catch === 'function') p.catch(() => undefined)
    } catch {
      /* ignore */
    }
  }
  try {
    navigator.vibrate?.(12)
  } catch {
    /* 忽略不支持振动的环境 */
  }
}

function scheduleLongPress() {
  clearLongPressTimer()
  longPressTimer = window.setTimeout(startLongPressBoost, LONG_PRESS_DELAY)
}

function cancelLongPress({ restore = true } = {}) {
  clearLongPressTimer()
  if (!longPressActive.value) return
  longPressActive.value = false
  const el = videoEl.value
  if (restore && el) {
    try {
      el.playbackRate = playbackRate.value
    } catch {
      /* ignore */
    }
  }
}

function onPointerDown(e) {
  if (e.pointerType === 'mouse' && e.button !== 0) return
  if (gesture) return
  if (e.target?.closest?.('.vp-controls, button, input, a, select')) return
  // 阻止浏览器把纵向拖动识别为页面滚动/原生手势，否则移动端会触发 pointercancel 导致切图失效
  if (e.cancelable) e.preventDefault()
  const el = videoEl.value
  const width = stageEl.value?.getBoundingClientRect?.().width || 0
  gesture = {
    id: e.pointerId,
    x: e.clientX,
    y: e.clientY,
    mode: 'pending',
    startTime: el?.currentTime || 0,
    width,
  }
  scheduleLongPress()
  try {
    stageEl.value?.setPointerCapture?.(e.pointerId)
  } catch {
    /* 忽略不支持指针捕获的环境 */
  }
}

function onPointerMove(e) {
  const g = gesture
  if (!g || g.id !== e.pointerId) return
  const dx = e.clientX - g.x
  const dy = e.clientY - g.y
  const distance = Math.hypot(dx, dy)
  if (distance > 8) clearLongPressTimer()
  if (longPressActive.value && distance > 18) cancelLongPress()
  if (g.mode === 'pending' && distance > 12) {
    cancelLongPress()
    tap.cancelPending()
    // 方向锁定：左右拖动 → 调进度；上下/其他方向交由外层切图或忽略
    g.mode = props.dragSeek && Math.abs(dx) > Math.abs(dy) ? 'seek' : 'ignore'
  }
  if (g.mode === 'seek' && e.cancelable) e.preventDefault()
  if (g.mode === 'seek') {
    const el = videoEl.value
    const total = Number.isFinite(el?.duration) && el.duration > 0 ? el.duration : duration.value
    if (!total || !g.width) return
    const ratio = dx / g.width
    const target = Math.min(total, Math.max(0, g.startTime + ratio * total))
    scrubbing.value = true
    currentTime.value = target
    seekingPreview.value = target
    if (el) {
      try {
        el.currentTime = target
      } catch {
        /* 元数据尚未就绪时忽略 seek */
      }
    }
  }
}

function onPointerUp(e) {
  if (!gesture || gesture.id !== e.pointerId) return
  const g = gesture
  gesture = null
  try {
    stageEl.value?.releasePointerCapture?.(e.pointerId)
  } catch {
    /* ignore */
  }
  clearLongPressTimer()
  if (longPressActive.value) {
    // 长按倍速松手：恢复用户选定倍速，且不触发单击/双击
    cancelLongPress()
    tap.cancelPending()
    return
  }
  if (g.mode === 'seek') {
    scrubbing.value = false
    seekingPreview.value = null
    emitProgress()
    return
  }
  if (g.mode === 'ignore' || Math.hypot(e.clientX - g.x, e.clientY - g.y) > 10) {
    tap.cancelPending()
    return
  }
  tap.handle(e)
}

function onPointerCancel() {
  gesture = null
  scrubbing.value = false
  seekingPreview.value = null
  cancelLongPress()
  tap.cancelPending()
}

async function attemptPlay() {
  const el = videoEl.value
  if (!el || !props.src || state.value === 'error') return
  errorMessage.value = ''
  try {
    el.muted = isMuted.value
    const result = el.play()
    if (result && typeof result.then === 'function') await result
  } catch {
    // 自动播放被策略拒绝（如低电量模式 / iOS）：降级为点击播放，不反复重试
    autoplayBlocked.value = true
    if (!props.controlled) controlsVisible.value = true
    if (videoEl.value?.paused) setState('paused')
  }
}

function tryAutoplay() {
  if (!props.autoplay || !props.active || !props.src) return
  if (autoplayAttempted || autoplayBlocked.value || state.value === 'error') return
  autoplayAttempted = true
  attemptPlay()
}

function resetPlayback() {
  cancelLongPress({ restore: false })
  clearTapPauseHint()
  rateSheetOpen.value = false
  currentTime.value = 0
  duration.value = 0
  errorMessage.value = ''
  autoplayBlocked.value = false
  buffering.value = false
  firstFrameReady.value = false
  controlsVisible.value = true
  autoplayAttempted = false
  resumeOnActive = false
  seekingPreview.value = null
  watchedMs = 0
  lastTime = 0
  playbackRate.value = 1
  if (videoEl.value) {
    try {
      videoEl.value.playbackRate = 1
    } catch {
      /* ignore */
    }
  }
}

function onLoadedMetadata() {
  const el = videoEl.value
  if (!el || state.value === 'error') return
  duration.value = Number.isFinite(el.duration) ? el.duration : 0
  if (el.paused && state.value === 'loading') setState('paused')
  tryAutoplay()
  emitProgress()
}

function onDurationChange() {
  const el = videoEl.value
  if (!el) return
  if (Number.isFinite(el.duration)) duration.value = el.duration
}

function onTimeUpdate() {
  const el = videoEl.value
  if (!el || scrubbing.value) return
  const ct = el.currentTime || 0
  // 仅累计正常播放增量，避免 seek 跳变被误计为播放时长
  if (state.value === 'playing') {
    const delta = ct - lastTime
    if (delta > 0 && delta <= 1.5) watchedMs += delta * 1000
  }
  lastTime = ct
  currentTime.value = ct
  if (!firstFrameReady.value && el.readyState >= 2) firstFrameReady.value = true
  if (!duration.value && Number.isFinite(el.duration)) duration.value = el.duration
  emitProgress()
}

function onPlay() {
  autoplayBlocked.value = false
  buffering.value = false
  lastTime = videoEl.value?.currentTime || 0
  setState('playing')
}

function onPlaying() {
  buffering.value = false
  firstFrameReady.value = true
}

function onPause() {
  if (state.value === 'ended' || state.value === 'error') return
  buffering.value = false
  setState('paused')
  emitProgress()
}

function onEnded() {
  buffering.value = false
  if (!props.controlled) controlsVisible.value = true
  currentTime.value = duration.value || currentTime.value
  setState('ended')
  emitProgress()
  emit('ended')
}

function onWaiting() {
  if (state.value === 'playing') buffering.value = true
}

function onCanPlay() {
  buffering.value = false
}

function onError() {
  const code = videoEl.value?.error?.code
  const map = {
    1: '播放已中止',
    2: '网络错误，无法加载视频',
    3: '视频解码失败，可能格式或编码不受支持',
    4: '视频文件缺失或无法读取',
  }
  errorMessage.value = map[code] || '视频无法播放'
  buffering.value = false
  if (!props.controlled) controlsVisible.value = true
  setState('error')
}

async function onPlayPause() {
  const el = videoEl.value
  if (!el) return
  if (state.value === 'error') {
    retry()
    return
  }
  if (state.value === 'ended') {
    el.currentTime = 0
    currentTime.value = 0
    autoplayBlocked.value = false
    await attemptPlay()
    return
  }
  if (el.paused) {
    autoplayBlocked.value = false
    await attemptPlay()
  } else {
    el.pause()
  }
}

function onBigPlay() {
  onPlayPause()
}

function retry() {
  const el = videoEl.value
  if (!el || !props.src) return
  errorMessage.value = ''
  autoplayBlocked.value = false
  autoplayAttempted = true
  buffering.value = true
  setState('loading')
  nextTick(() => {
    el.load?.()
    attemptPlay()
  })
}

function onToggleMute() {
  isMuted.value = !isMuted.value
  emit('update:muted', isMuted.value)
}

function onSeekStart() {
  scrubbing.value = true
}

function onSeekInput(e) {
  const value = Number(e.target?.value) || 0
  currentTime.value = value
  const el = videoEl.value
  if (el && Number.isFinite(value)) {
    try {
      el.currentTime = value
    } catch {
      /* 元数据尚未就绪时忽略 seek */
    }
  }
  emitProgress()
}

function onSeekEnd() {
  scrubbing.value = false
  emitProgress()
}

function applyRate(next) {
  if (!PLAYBACK_RATES.includes(next)) return
  playbackRate.value = next
  if (videoEl.value) {
    try {
      videoEl.value.playbackRate = longPressActive.value ? LONG_PRESS_RATE : next
    } catch {
      /* ignore */
    }
  }
}

function openRateSheet() {
  if (!props.src) return
  cancelLongPress()
  tap.cancelPending()
  rateSheetOpen.value = true
}

function toggleLoop() {
  loopInner.value = !loopInner.value
  if (videoEl.value) videoEl.value.loop = loopInner.value
}

function onVisibilityChange() {
  if (document.hidden) {
    cancelLongPress()
    rateSheetOpen.value = false
    videoEl.value?.pause?.()
    buffering.value = false
  }
}

watch(
  () => props.src,
  (next) => {
    resetPlayback()
    if (!next) {
      setState('idle')
      return
    }
    buffering.value = true
    setState('loading')
    nextTick(() => {
      const el = videoEl.value
      if (!el) return
      el.load?.()
      // 部分浏览器不会在 load() 后重复触发 loadedmetadata（同源切换），兜底尝试一次
      if (el.readyState >= 1) onLoadedMetadata()
    })
  },
)

watch(
  () => props.active,
  (value) => {
    const el = videoEl.value
    if (!el) return
    if (!value) {
      cancelLongPress()
      rateSheetOpen.value = false
      if (!el.paused) {
        resumeOnActive = true
        el.pause()
      }
    } else if (resumeOnActive && props.src && state.value !== 'error') {
      resumeOnActive = false
      attemptPlay()
    }
  },
)

watch(
  () => props.muted,
  (value) => {
    if (value != null && value !== isMuted.value) isMuted.value = value
  },
)
watch(isMuted, (value) => {
  if (videoEl.value) videoEl.value.muted = value
})
watch(
  () => props.loop,
  (value) => {
    loopInner.value = value
    if (videoEl.value) videoEl.value.loop = value
  },
)

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange)
  if (props.src) {
    buffering.value = true
    setState('loading')
  }
})
let unregisterActiveVideo = null
onMounted(() => {
  unregisterActiveVideo = registerActiveVideo(videoEl.value)
})
onBeforeUnmount(() => {
  unregisterActiveVideo?.()
  unregisterActiveVideo = null
  document.removeEventListener('visibilitychange', onVisibilityChange)
  tap.cancel()
  clearTapPauseHint()
  cancelLongPress({ restore: false })
  gesture = null
  const el = videoEl.value
  if (el) {
    el.pause?.()
    el.removeAttribute('src')
    el.load?.()
  }
  playbackMachine.release()
})
</script>

<template>
  <div
    ref="stageEl"
    class="vp"
    :class="{ 'controls-hidden': !controlsShown, 'boost-active': longPressActive }"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerCancel"
    @contextmenu.prevent
  >
    <video
      ref="videoEl"
      class="vp-video"
      :src="src || undefined"
      :poster="poster || undefined"
      playsinline
      webkit-playsinline
      decoding="async"
      :preload="preload"
      :muted="isMuted"
      :loop="loopInner"
      @loadedmetadata="onLoadedMetadata"
      @durationchange="onDurationChange"
      @timeupdate="onTimeUpdate"
      @play="onPlay"
      @playing="onPlaying"
      @pause="onPause"
      @ended="onEnded"
      @waiting="onWaiting"
      @canplay="onCanPlay"
      @error="onError"
    ></video>

    <Transition name="vp-poster">
      <img
        v-if="poster && !firstFrameReady"
        class="vp-poster"
        :src="poster"
        alt=""
        aria-hidden="true"
        draggable="false"
      />
    </Transition>

    <div v-if="state === 'loading' || buffering" class="vp-loading" aria-hidden="true">
      <VideoIcon name="spinner" :size="32" class="vp-spin" />
    </div>

    <button
      v-if="!tapToPause && showBigPlay"
      class="vp-big-play"
      type="button"
      :aria-label="state === 'ended' ? '重播' : '播放视频'"
      @click.stop="onBigPlay"
    >
      <span class="vp-big-circle"><VideoIcon :name="bigIcon" :size="28" /></span>
      <span v-if="autoplayBlocked" class="vp-big-tip">点击播放</span>
    </button>

    <!-- 单击暂停提示：清晰可见的半透明播放圆钮，无全屏遮罩，短暂显形后自动淡出 -->
    <Transition name="vp-pause-hint">
      <div
        v-if="tapToPause && (tapPauseHint || autoplayBlocked)"
        class="vp-tap-pause"
        aria-hidden="true"
      >
        <span class="vp-tap-pause-circle"><VideoIcon name="play" :size="30" /></span>
        <span v-if="autoplayBlocked" class="vp-tap-pause-tip">点击播放</span>
      </div>
    </Transition>

    <Transition name="boost">
      <div v-if="longPressActive" class="vp-boost" role="status" aria-live="polite">
        <span class="vp-boost-pulse" aria-hidden="true"></span>
        <span class="vp-boost-main">{{ formatPlaybackRate(LONG_PRESS_RATE) }} 倍速播放中</span>
        <span class="vp-boost-sub">松手恢复 {{ formatPlaybackRate(playbackRate) }}</span>
      </div>
    </Transition>

    <div v-if="seekingPreview != null" class="vp-seek-preview" aria-hidden="true">
      {{ formatDuration(seekingPreview * 1000) }}
      <span>/ {{ formatDuration(duration * 1000) }}</span>
    </div>

    <div v-if="state === 'error'" class="vp-error" role="alert">
      <p>{{ errorMessage || '视频播放失败' }}</p>
      <button class="btn sm ghost" type="button" @click.stop="retry">
        <VideoIcon name="refresh" :size="15" />
        重试
      </button>
    </div>

    <div class="vp-controls" @pointerdown.stop @pointerup.stop @pointercancel.stop>
      <input
        class="vp-seek"
        type="range"
        min="0"
        :max="duration || 1"
        step="0.05"
        :value="currentTime"
        :disabled="!duration"
        :style="seekStyle"
        aria-label="播放进度"
        @pointerdown="onSeekStart"
        @input="onSeekInput"
        @change="onSeekEnd"
        @pointerup="onSeekEnd"
        @pointercancel="onSeekEnd"
      />
      <div class="vp-bar">
        <button
          class="vp-btn"
          type="button"
          :aria-label="playing ? '暂停' : state === 'ended' ? '重播' : '播放'"
          @click="onPlayPause"
        >
          <VideoIcon :name="playIcon" :size="21" />
        </button>
        <button
          class="vp-btn"
          type="button"
          :aria-label="isMuted ? '取消静音' : '静音'"
          :title="isMuted ? '取消静音' : '静音'"
          @click="onToggleMute"
        >
          <VideoIcon :name="isMuted ? 'mute' : 'volume'" :size="19" />
        </button>
        <span class="vp-time">
          {{ formatDuration(currentTime * 1000) }} / {{ formatDuration(duration * 1000) }}
        </span>
        <button
          class="vp-rate-btn"
          :class="{ boosted: longPressActive }"
          type="button"
          aria-label="播放倍速"
          aria-haspopup="dialog"
          :aria-expanded="rateSheetOpen"
          title="倍速播放"
          @click="openRateSheet"
        >
          <span class="vp-rate-val">{{ formatPlaybackRate(playbackRate) }}</span>
          <span class="vp-rate-caret" aria-hidden="true">▾</span>
        </button>
        <button
          class="vp-btn vp-btn-sm"
          :class="{ on: loopInner }"
          type="button"
          :aria-pressed="loopInner"
          aria-label="循环播放"
          title="循环播放"
          @click="toggleLoop"
        >
          <VideoIcon name="loop" :size="17" />
        </button>
        <span class="vp-bar-space"></span>
        <slot name="controls-extra"></slot>
      </div>
    </div>

    <slot name="overlay"></slot>

    <VideoRateSheet
      :open="rateSheetOpen"
      :model-value="playbackRate"
      @update:model-value="applyRate"
      @close="rateSheetOpen = false"
    />
  </div>
</template>

<style scoped>
.vp {
  position: relative;
  width: 100%;
  height: 100%;
  display: grid;
  place-items: center;
  background: #000;
  overflow: hidden;
  /* 视频舞台自行处理拖动/切图/点击手势，禁止浏览器接管纵向滚动与缩放手势 */
  touch-action: none;
  -webkit-user-select: none;
  user-select: none;
  -webkit-touch-callout: none;
}
.vp-video {
  width: 100%;
  height: 100%;
  max-height: 100%;
  object-fit: contain;
  object-position: center;
  background: #000;
  display: block;
  /* 指针事件统一由外层舞台处理，避免移动端 video 原生手势抢占导致滑动/点击失效 */
  pointer-events: none;
  -webkit-user-drag: none;
}
.vp-poster {
  position: absolute;
  inset: 0;
  z-index: 1;
  width: 100%;
  height: 100%;
  object-fit: contain;
  object-position: center;
  background: #000;
  pointer-events: none;
  -webkit-user-drag: none;
}
.vp-poster-leave-active { transition: opacity 0.24s ease; }
.vp-poster-leave-to { opacity: 0; }
.vp-loading {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: grid;
  place-items: center;
  color: #fff;
  pointer-events: none;
}
.vp-loading::before {
  content: '';
  position: absolute;
  width: 56px;
  height: 56px;
  border-radius: 50%;
  background: rgba(14, 14, 20, 0.42);
  border: 1px solid rgba(255, 255, 255, 0.16);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12), 0 6px 20px rgba(0, 0, 0, 0.3);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
}
.vp-spin { animation: vp-spin 0.9s linear infinite; }
@keyframes vp-spin { to { transform: rotate(360deg); } }

.vp-big-play {
  position: absolute;
  left: 50%;
  top: 50%;
  z-index: 2;
  transform: translate(-50%, -50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 9px;
  padding: 0;
  border: none;
  background: transparent;
  color: #fff;
}
.vp-big-circle {
  width: 68px;
  height: 68px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: rgba(14, 14, 20, 0.62);
  border: 1px solid rgba(255, 255, 255, 0.24);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 10px 30px rgba(0, 0, 0, 0.42);
  backdrop-filter: blur(12px) saturate(1.3);
  -webkit-backdrop-filter: blur(12px) saturate(1.3);
  transition: transform 0.16s cubic-bezier(0.22, 1, 0.36, 1), background 0.15s ease;
}
.vp-big-play:active .vp-big-circle { transform: scale(0.93); background: rgba(14, 14, 20, 0.8); }
.vp-big-tip {
  padding: 4px 11px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.58);
  font-size: 12px;
  line-height: 1.5;
}
.vp-tap-pause {
  position: absolute;
  left: 50%;
  top: 50%;
  z-index: 2;
  transform: translate(-50%, -50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  color: #fff;
  pointer-events: none;
}
.vp-tap-pause-circle {
  width: 60px;
  height: 60px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: rgba(10, 10, 16, 0.44);
  border: 1px solid rgba(255, 255, 255, 0.26);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 6px 22px rgba(0, 0, 0, 0.42);
  backdrop-filter: blur(10px) saturate(1.25);
  -webkit-backdrop-filter: blur(10px) saturate(1.25);
}
.vp-tap-pause .app-icon { margin-left: 2px; }
.vp-tap-pause-tip {
  padding: 3px 10px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.42);
  font-size: 11.5px;
  color: rgba(255, 255, 255, 0.9);
}
.vp-pause-hint-enter-active, .vp-pause-hint-leave-active {
  transition: opacity 0.26s cubic-bezier(0.22, 1, 0.36, 1), transform 0.26s cubic-bezier(0.22, 1, 0.36, 1);
}
.vp-pause-hint-enter-from, .vp-pause-hint-leave-to {
  opacity: 0;
  transform: translate(-50%, -50%) scale(0.94);
}

.vp-boost {
  position: absolute;
  left: 50%;
  top: calc(72px + var(--safe-top));
  z-index: 5;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border-radius: 999px;
  background: rgba(18, 18, 24, 0.82);
  border: 1px solid rgba(255, 255, 255, 0.16);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  backdrop-filter: blur(14px) saturate(1.3);
  -webkit-backdrop-filter: blur(14px) saturate(1.3);
  color: #fff;
  white-space: nowrap;
  pointer-events: none;
}
.vp-boost-pulse {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 0 rgba(255, 45, 85, 0.55);
  animation: vp-boost-pulse 1.1s ease-out infinite;
}
.vp-boost-main { font-size: 12.5px; font-weight: 700; font-variant-numeric: tabular-nums; }
.vp-boost-sub { font-size: 11px; color: rgba(255, 255, 255, 0.66); }
@keyframes vp-boost-pulse {
  0% { box-shadow: 0 0 0 0 rgba(255, 45, 85, 0.55); }
  70% { box-shadow: 0 0 0 7px rgba(255, 45, 85, 0); }
  100% { box-shadow: 0 0 0 0 rgba(255, 45, 85, 0); }
}
.boost-enter-active, .boost-leave-active { transition: opacity 0.16s ease, transform 0.16s ease; }
.boost-enter-from, .boost-leave-to { opacity: 0; transform: translate(-50%, -6px); }

.vp-seek-preview {
  position: absolute;
  left: 50%;
  top: 50%;
  z-index: 4;
  transform: translate(-50%, -50%);
  padding: 8px 16px;
  border-radius: 12px;
  background: rgba(0, 0, 0, 0.72);
  border: 1px solid rgba(255, 255, 255, 0.16);
  color: #fff;
  font-size: 18px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}
.vp-seek-preview span { font-size: 12px; font-weight: 400; color: rgba(255, 255, 255, 0.7); }

.vp-error {
  position: absolute;
  left: 50%;
  top: 50%;
  z-index: 4;
  transform: translate(-50%, -50%);
  width: min(82%, 320px);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 18px 16px;
  border-radius: 14px;
  background: rgba(20, 20, 26, 0.9);
  border: 1px solid var(--line-strong);
  color: var(--text);
  text-align: center;
}
.vp-error p { margin: 0; font-size: 13px; line-height: 1.6; color: var(--text-2); }

.vp-controls {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 3;
  padding: 26px 12px calc(10px + var(--safe-bottom));
  background: linear-gradient(180deg, transparent 0%, rgba(0, 0, 0, 0.42) 42%, rgba(0, 0, 0, 0.86) 100%);
  transition: opacity 0.2s ease, transform 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}
.vp.controls-hidden .vp-controls {
  opacity: 0;
  transform: translateY(8px);
  pointer-events: none;
}
.vp-seek {
  display: block;
  width: 100%;
  height: 18px;
  margin: 0 0 4px;
  padding: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  cursor: pointer;
  -webkit-appearance: none;
  appearance: none;
  --seek-p: 0%;
}
.vp-seek:focus {
  border-color: transparent;
  box-shadow: none;
}
.vp-seek:disabled { opacity: 0.5; cursor: default; }
.vp-seek::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 999px;
  background: linear-gradient(
    90deg,
    var(--accent) 0%,
    var(--accent) var(--seek-p),
    rgba(255, 255, 255, 0.3) var(--seek-p),
    rgba(255, 255, 255, 0.3) 100%
  );
}
.vp-seek::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 12px;
  height: 12px;
  margin-top: -4px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.45);
}
.vp-seek::-moz-range-track {
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.3);
}
.vp-seek::-moz-range-progress {
  height: 4px;
  border-radius: 999px;
  background: var(--accent);
}
.vp-seek::-moz-range-thumb {
  width: 12px;
  height: 12px;
  border: none;
  border-radius: 50%;
  background: #fff;
}
.vp-bar {
  display: flex;
  align-items: center;
  gap: 2px;
}
.vp-btn {
  flex: none;
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: #fff;
  transition: background 0.15s ease, transform 0.14s ease;
}
@media (hover: hover) {
  .vp-btn:hover, .vp-rate-btn:hover { background: rgba(255, 255, 255, 0.16); }
}
.vp-btn:focus-visible, .vp-rate-btn:focus-visible {
  outline: 2px solid rgba(255, 255, 255, 0.72);
  outline-offset: 2px;
}
.vp-btn:active { background: rgba(255, 255, 255, 0.14); transform: scale(0.94); }
.vp-btn.on { color: var(--accent-2); }
.vp-btn-sm { width: 32px; height: 32px; }
.vp-rate-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 32px;
  padding: 0 9px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.2px;
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  transition: background 0.15s ease, transform 0.14s ease, border-color 0.15s ease;
}
.vp-rate-btn:active { transform: scale(0.94); background: rgba(255, 255, 255, 0.2); }
.vp-rate-btn.boosted {
  border-color: rgba(255, 45, 85, 0.72);
  background: rgba(255, 45, 85, 0.24);
}
.vp-rate-caret {
  font-size: 8px;
  line-height: 1;
  opacity: 0.72;
  transform: translateY(-0.5px);
}
.vp-time {
  flex: none;
  margin-left: 4px;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  color: rgba(255, 255, 255, 0.86);
  letter-spacing: 0.2px;
}
.vp-bar-space { flex: 1; min-width: 0; }
</style>
