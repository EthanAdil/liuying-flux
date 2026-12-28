<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useImageZoom } from '@/composables/useImageZoom'
import { useVerticalSwipe, TAP_SLOP } from '@/composables/useVerticalSwipe'
import { useTapGesture } from '@/composables/useTapGesture'

/**
 * 图片展示舞台：仅作为手势协调器，把三项能力解耦组合
 * - 缩放：useImageZoom（滚轮 / 双指捏合 / 拖拽平移 / 边界回弹，0.5x~10x）
 * - 上下滑动切图：useVerticalSwipe（阈值 10px，仅 1:1 原始比例可用）
 * - 单击 / 双击：useTapGesture
 * 互斥调控：非 1:1 缩放比例时禁用上下滑动切图；回到 1:1 自动恢复
 */
const props = defineProps({
  src: { type: String, default: '' },
  alt: { type: String, default: '' },
  /** 宽/高；为 0 时回退到图片解码后的自然比例 */
  aspect: { type: Number, default: 0 },
  /** 切图标识：变化时重置缩放与平移 */
  resetKey: { type: [String, Number], default: '' },
  /** 切图方向：决定 300ms 切换动画的滑动方向 */
  switchDirection: { type: String, default: 'next' },
  /** 1:1 时是否允许上下滑动切图 */
  swipeEnabled: { type: Boolean, default: false },
  /** 双击行为：'zoom' 双击缩放 | 'like' 双击喜欢 | 'none' 不区分双击 */
  doubleTapAction: { type: String, default: 'zoom' },
  tapDelay: { type: Number, default: 260 },
  minScale: { type: Number, default: 0.5 },
  maxScale: { type: Number, default: 10 },
  referrerPolicy: { type: String, default: 'no-referrer' },
})
const emit = defineEmits(['tap', 'double-tap', 'swipe', 'zoom'])

const stage = ref(null)
const naturalAspect = ref(0)
const aspectValue = computed(() => (props.aspect > 0 ? props.aspect : naturalAspect.value || 0))

// ---------- 独立模块：缩放 / 滑动切图 / 点击 ----------
const zoom = useImageZoom({
  stageRef: stage,
  aspect: aspectValue,
  minScale: props.minScale,
  maxScale: props.maxScale,
})

let lastSwipeAt = 0

const tap = useTapGesture({
  delay: props.tapDelay,
  doubleTap: props.doubleTapAction !== 'none',
  onTap: ({ x, y }) => {
    if (performance.now() - lastSwipeAt < 350) return
    emit('tap', { x, y, zoomed: zoom.zoomed.value, scale: zoom.scale.value })
  },
  onDoubleTap: ({ x, y }) => {
    if (performance.now() - lastSwipeAt < 350) return
    if (props.doubleTapAction === 'like') emit('double-tap', { x, y })
    else if (props.doubleTapAction === 'zoom') zoom.toggleZoomAt(x, y)
  },
})

// 互斥调控：只有处于 1:1 原始比例且允许切图时才启用上下滑动切图
const swipeAllowed = computed(() => zoom.isOriginal.value && props.swipeEnabled)
const swipe = useVerticalSwipe({ isEnabled: () => swipeAllowed.value })

const zoomed = zoom.zoomed
const canPan = zoom.canPan
const scaleLabel = zoom.scaleLabel
const imgStyle = zoom.imgStyle
const animating = zoom.animating
const dragging = zoom.dragging
const switchName = computed(() =>
  props.switchDirection === 'prev' ? 'zswitch-prev' : 'zswitch-next',
)

// ---------- 手势协调器：显式状态机 none | swipe | pan | pinch ----------
const pointers = new Map()
let mode = 'none'
let activePointerId = null
let rectCache = null
let gestureStart = { x: 0, y: 0 }
let gestureMoved = false

function pointsList() {
  return [...pointers.values()]
}

function onPointerDown(e) {
  if (!props.src) return
  if (e.pointerType === 'mouse' && e.button !== 0) return
  const el = stage.value
  if (!el) return
  if (e.cancelable) e.preventDefault()
  try {
    el.setPointerCapture(e.pointerId)
  } catch {
    /* 忽略不支持指针捕获的环境 */
  }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })

  if (pointers.size === 1) {
    rectCache = el.getBoundingClientRect()
    gestureStart = { x: e.clientX, y: e.clientY }
    gestureMoved = false
    activePointerId = e.pointerId
    if (zoom.isOriginal.value) {
      // 原始 1:1：交给滑动切图模块（内部含 10px 阈值与点击判定）
      zoom.stopAnim()
      mode = 'swipe'
      swipe.start(e)
    } else {
      // 非 1:1：滑动切图被互斥禁用，单指手势交给缩放模块平移
      mode = 'pan'
      zoom.beginPan({ x: e.clientX, y: e.clientY })
    }
    return
  }

  if (pointers.size === 2) {
    rectCache = el.getBoundingClientRect()
    // 双指落下：终止滑动/点击判定，进入捏合缩放
    swipe.cancel()
    tap.cancel()
    mode = 'pinch'
    activePointerId = null
    gestureMoved = true
    zoom.beginPinch(pointsList(), rectCache)
  }
}

function onPointerMove(e) {
  if (!pointers.has(e.pointerId)) return
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })

  if (mode === 'pinch') {
    if (pointers.size >= 2) zoom.movePinch(pointsList())
    return
  }
  if (e.pointerId !== activePointerId) return

  if (!gestureMoved) {
    const dx = e.clientX - gestureStart.x
    const dy = e.clientY - gestureStart.y
    if (Math.hypot(dx, dy) > TAP_SLOP) {
      gestureMoved = true
      // 位移超出点击容差：取消待触发的单击，避免滑动/拖拽过程中误切浮层
      tap.cancelPending()
    }
  }

  if (mode === 'pan') {
    zoom.movePan({ x: e.clientX, y: e.clientY })
  } else if (mode === 'swipe') {
    swipe.move(e)
  }
}

function onPointerUp(e) {
  if (!pointers.has(e.pointerId)) return
  pointers.delete(e.pointerId)
  try {
    stage.value?.releasePointerCapture?.(e.pointerId)
  } catch {
    /* 已自动释放 */
  }
  const cancelled = e.type === 'pointercancel'

  if (mode === 'pinch') {
    if (pointers.size >= 2) {
      const rect = rectCache || stage.value?.getBoundingClientRect()
      if (rect) {
        rectCache = rect
        zoom.beginPinch(pointsList(), rect)
      }
      return
    }
    if (pointers.size === 1) {
      // 松开一指：平滑过渡为单指平移，保持当前缩放比例（滑动仍禁用）
      const [id, p] = [...pointers.entries()][0]
      mode = 'pan'
      activePointerId = id
      gestureStart = { x: p.x, y: p.y }
      gestureMoved = true
      zoom.beginPan(p)
      return
    }
    mode = 'none'
    activePointerId = null
    gestureMoved = false
    zoom.endPinch()
    return
  }

  if (e.pointerId !== activePointerId) return
  if (pointers.size > 0) return
  const prevMode = mode
  mode = 'none'
  activePointerId = null

  if (prevMode === 'pan') {
    zoom.endPan()
    if (!cancelled && !gestureMoved) tap.handle(e)
    gestureMoved = false
    return
  }

  if (prevMode === 'swipe') {
    if (cancelled) {
      swipe.cancel()
      gestureMoved = false
      return
    }
    const result = swipe.end(e)
    gestureMoved = false
    if (!result) return
    if (result.type === 'swipe') {
      lastSwipeAt = performance.now()
      tap.cancel()
      emit('swipe', result.dir)
      return
    }
    if (result.type === 'tap') tap.handle(e)
  }
}

function onWheel(e) {
  if (!props.src) return
  e.preventDefault()
  // 手势进行中不响应滚轮，避免与捏合/滑动互相干扰
  if (pointers.size > 0) return
  const el = stage.value
  if (!el) return
  tap.cancel()
  swipe.cancel()
  zoom.handleWheel(e, el.getBoundingClientRect())
}

function resetToOriginal() {
  tap.cancel()
  swipe.cancel()
  zoom.reset(true)
}

function onImgLoad(e) {
  const img = e.target
  if (img?.naturalWidth && img?.naturalHeight) {
    naturalAspect.value = img.naturalWidth / img.naturalHeight
  }
}

watch(
  () => [props.src, props.resetKey],
  ([src], prev) => {
    tap.cancel()
    swipe.cancel()
    pointers.clear()
    mode = 'none'
    activePointerId = null
    gestureMoved = false
    // 仅图片源变化时清空自然比例（同一张图重新展示时不会再次触发 load 事件）
    if (!prev || src !== prev[0]) naturalAspect.value = 0
    zoom.reset(false)
  },
)

watch(
  () => props.aspect,
  () => {
    if (zoom.zoomed.value) zoom.settle()
  },
)

// 互斥调控：一旦进入非 1:1 缩放状态，立即终止任何滑动切图判定
watch(
  () => zoom.isOriginal.value,
  (original) => {
    if (!original) swipe.cancel()
  },
)

// 放大细看作为正向反馈信号（仅供父级记录，不阻塞手势）
watch(
  () => zoom.scale.value,
  (scale) => {
    if (scale > 1.05) emit('zoom', scale)
  },
)

let ro = null
onMounted(() => {
  const el = stage.value
  if (!el) return
  zoom.handleStageResize(el.clientWidth, el.clientHeight)
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => {
      const rect = el.getBoundingClientRect()
      zoom.handleStageResize(rect.width, rect.height)
    })
    ro.observe(el)
  }
})

onBeforeUnmount(() => {
  ro?.disconnect()
  tap.cancel()
  swipe.cancel()
  zoom.dispose()
})
</script>

<template>
  <div
    ref="stage"
    class="zstage"
    :class="{
      'is-zoomed': zoomed,
      'is-original': !zoomed,
      'is-pannable': canPan,
      'is-dragging': dragging,
      'is-animating': animating,
    }"
    @wheel.prevent="onWheel"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @contextmenu.prevent
  >
    <!-- 切图动画固定 300ms：仅对帧容器做 transform / opacity 过渡，不影响内部缩放变换 -->
    <Transition :name="switchName">
      <div v-if="src" :key="src" class="zframe">
        <img
          :src="src"
          :alt="alt"
          class="zimg"
          :style="imgStyle"
          :referrerpolicy="referrerPolicy"
          draggable="false"
          decoding="async"
          @load="onImgLoad"
          @dragstart.prevent
        />
      </div>
    </Transition>

    <!-- 倍率徽标：非 1:1 时显示，点击可恢复 1:1 并重新启用滑动切图 -->
    <Transition name="zbadge">
      <button
        v-if="zoomed"
        type="button"
        class="z-badge"
        title="恢复 1:1 原始比例"
        aria-label="恢复 1:1 原始比例"
        @pointerdown.stop
        @click.stop="resetToOriginal"
      >
        {{ scaleLabel }}
      </button>
    </Transition>
  </div>
</template>

<style scoped>
.zstage {
  position: absolute;
  inset: 0;
  z-index: 1;
  overflow: hidden;
  background: transparent;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  overscroll-behavior: contain;
  cursor: default;
}
.zstage.is-pannable { cursor: grab; }
.zstage.is-dragging { cursor: grabbing; }

.zframe {
  position: absolute;
  inset: 0;
}

.zimg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  image-rendering: auto;
  transform-origin: center center;
  pointer-events: none;
  user-select: none;
  -webkit-user-drag: none;
  -webkit-user-select: none;
}
.zstage.is-animating .zimg {
  transition: transform 0.34s cubic-bezier(0.22, 1.18, 0.36, 1);
}

/* 切图过渡：时长 300ms，仅使用 transform + opacity 走合成层保证流畅 */
.zswitch-next-enter-active,
.zswitch-next-leave-active,
.zswitch-prev-enter-active,
.zswitch-prev-leave-active {
  transition: transform 0.3s cubic-bezier(0.22, 0.72, 0.25, 1), opacity 0.3s ease;
}
.zswitch-next-enter-from { opacity: 0; transform: translate3d(0, 32px, 0); }
.zswitch-next-leave-to { opacity: 0; transform: translate3d(0, -32px, 0); }
.zswitch-prev-enter-from { opacity: 0; transform: translate3d(0, -32px, 0); }
.zswitch-prev-leave-to { opacity: 0; transform: translate3d(0, 32px, 0); }

.z-badge {
  position: absolute;
  left: 50%;
  top: calc(64px + var(--safe-top));
  transform: translateX(-50%);
  padding: 4px 11px;
  border-radius: 999px;
  background: rgba(16, 16, 22, 0.62);
  border: 1px solid rgba(255, 255, 255, 0.16);
  color: #fff;
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.3px;
  font-variant-numeric: tabular-nums;
  line-height: 1.5;
  white-space: nowrap;
  pointer-events: auto;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
}
.zbadge-enter-active, .zbadge-leave-active { transition: opacity 0.16s ease; }
.zbadge-enter-from, .zbadge-leave-to { opacity: 0; }
</style>
