<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useTapGesture } from '@/composables/useTapGesture'
import { formatDuration } from '../media/videoMedia'
import { createPlaybackStateMachine } from '../services/playbackState'
import VideoIcon from './VideoIcon.vue'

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
  loop: { type: Boolean, default: false },
  tapDelay: { type: Number, default: 260 },
  /** 外部控制控件显隐（混合刷图流使用），默认 false 时由内部单击切换 */
  controlled: { type: Boolean, default: false },
  visible: { type: Boolean, default: true },
  /** 在画面上左右拖动调整进度（与上下滑切图按方向互斥） */
  dragSeek: { type: Boolean, default: false },
})
const emit = defineEmits(['tap', 'double-tap', 'ended', 'state', 'progress'])

const RATES = [1, 1.25, 1.5, 2, 0.75]

const stageEl = ref(null)
const videoEl = ref(null)
// 显式状态：idle | loading | playing | paused | ended | error
const state = ref('idle')
const muted = ref(props.initialMuted)
const controlsVisible = ref(true)
const autoplayBlocked = ref(false)
const buffering = ref(false)
const errorMessage = ref('')
const currentTime = ref(0)
const duration = ref(0)
const scrubbing = ref(false)
const loopInner = ref(props.loop)
const playbackRate = ref(1)
const seekingPreview = ref(null)

let autoplayAttempted = false
let resumeOnActive = false
let gesture = null
let watchedMs = 0
let lastTime = 0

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

const tap = useTapGesture({
  delay: props.tapDelay,
  doubleTap: true,
  onTap: ({ x, y }) => {
    if (!props.controlled) controlsVisible.value = !controlsVisible.value
    emit('tap', { x, y })
  },
  onDoubleTap: ({ x, y }) => {
    emit('double-tap', { x, y })
  },
})

function onPointerDown(e) {
  if (e.pointerType === 'mouse' && e.button !== 0) return
  if (e.target?.closest?.('.vp-controls, button, input, a')) return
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
  if (g.mode === 'pending' && Math.hypot(dx, dy) > 12) {
    tap.cancelPending()
    // 方向锁定：左右拖动 → 调进度；上下/其他方向交由外层切图或忽略
    g.mode = props.dragSeek && Math.abs(dx) > Math.abs(dy) ? 'seek' : 'ignore'
  }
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
  tap.cancelPending()
}

async function attemptPlay() {
  const el = videoEl.value
  if (!el || !props.src || state.value === 'error') return
  errorMessage.value = ''
  try {
    el.muted = muted.value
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
  currentTime.value = 0
  duration.value = 0
  errorMessage.value = ''
  autoplayBlocked.value = false
  buffering.value = false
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
  muted.value = !muted.value
  if (videoEl.value) videoEl.value.muted = muted.value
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

function cycleRate() {
  const idx = RATES.indexOf(playbackRate.value)
  const next = RATES[(idx + 1) % RATES.length]
  playbackRate.value = next
  if (videoEl.value) videoEl.value.playbackRate = next
}

function toggleLoop() {
  loopInner.value = !loopInner.value
  if (videoEl.value) videoEl.value.loop = loopInner.value
}

function onVisibilityChange() {
  if (document.hidden) {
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

watch(muted, (value) => {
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
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange)
  tap.cancel()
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
    :class="{ 'controls-hidden': !controlsShown }"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerCancel"
  >
    <video
      ref="videoEl"
      class="vp-video"
      :src="src || undefined"
      :poster="poster || undefined"
      playsinline
      webkit-playsinline
      preload="metadata"
      :muted="muted"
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

    <div v-if="state === 'loading' || buffering" class="vp-loading" aria-hidden="true">
      <VideoIcon name="spinner" :size="32" class="vp-spin" />
    </div>

    <button
      v-if="showBigPlay"
      class="vp-big-play"
      type="button"
      :aria-label="state === 'ended' ? '重播' : '播放视频'"
      @click.stop="onBigPlay"
    >
      <span class="vp-big-circle"><VideoIcon :name="bigIcon" :size="28" /></span>
      <span v-if="autoplayBlocked" class="vp-big-tip">点击播放</span>
    </button>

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
          :aria-label="muted ? '取消静音' : '静音'"
          :title="muted ? '取消静音' : '静音'"
          @click="onToggleMute"
        >
          <VideoIcon :name="muted ? 'mute' : 'volume'" :size="19" />
        </button>
        <span class="vp-time">
          {{ formatDuration(currentTime * 1000) }} / {{ formatDuration(duration * 1000) }}
        </span>
        <button class="vp-text-btn" type="button" aria-label="切换倍速" @click="cycleRate">
          {{ playbackRate }}x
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
  touch-action: manipulation;
}
.vp-video {
  width: 100%;
  height: 100%;
  max-height: 100%;
  object-fit: contain;
  background: #000;
  display: block;
}
.vp-loading {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: grid;
  place-items: center;
  color: #fff;
  pointer-events: none;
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
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  transition: transform 0.14s ease, background 0.15s ease;
}
.vp-big-play:active .vp-big-circle { transform: scale(0.93); background: rgba(14, 14, 20, 0.8); }
.vp-big-tip {
  padding: 4px 11px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.58);
  font-size: 12px;
  line-height: 1.5;
}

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
  background: linear-gradient(180deg, transparent 0%, rgba(0, 0, 0, 0.78) 100%);
  transition: opacity 0.18s ease, transform 0.18s ease;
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
.vp-btn:active { background: rgba(255, 255, 255, 0.14); transform: scale(0.94); }
.vp-btn.on { color: var(--accent-2); }
.vp-btn-sm { width: 32px; height: 32px; }
.vp-text-btn {
  flex: none;
  height: 32px;
  padding: 0 7px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: #fff;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  transition: background 0.15s ease;
}
.vp-text-btn:active { background: rgba(255, 255, 255, 0.14); }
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
