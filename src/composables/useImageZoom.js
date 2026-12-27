import { computed, ref, toValue } from 'vue'

/**
 * 图片缩放模块（与上下滑动切图逻辑完全独立）
 * - 负责缩放/平移状态、边界计算、滚轮缩放、双指捏合、拖拽平移与回弹
 * - 缩放范围 0.5x ~ 10x；接近 1:1 自动吸附，回到 1:1 后居中复位
 * - 不处理滑动切图与点击判定，由 ZoomableImage 协调器做互斥调度
 */
export const ORIGINAL_SCALE = 1
export const MIN_SCALE = 0.5
export const MAX_SCALE = 10
export const SCALE_EPSILON = 0.01 // 判定是否处于原始 1:1 比例的容差
const SNAP_EPSILON = 0.08 // 松手/滚轮接近 1:1 时的吸附范围
const ZOOM_ANIM_MS = 340
const DOUBLE_TAP_SCALE = 2

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v))
}

/** 越界阻尼：超出边界后位移逐渐衰减（橡皮筋效果），松手再弹性回弹 */
function rubber(v, limit, give = 48) {
  const over = Math.abs(v) - limit
  if (over <= 0) return v
  return Math.sign(v) * (limit + give * (1 - Math.exp(-over / give)))
}

export function useImageZoom({
  stageRef,
  aspect,
  minScale = MIN_SCALE,
  maxScale = MAX_SCALE,
  doubleTapScale = DOUBLE_TAP_SCALE,
} = {}) {
  const scale = ref(ORIGINAL_SCALE)
  const tx = ref(0)
  const ty = ref(0)
  const animating = ref(false)
  const dragging = ref(false)
  const stageW = ref(0)
  const stageH = ref(0)

  let animTimer = 0
  let pinchState = null
  let panState = null

  const isOriginal = computed(() => Math.abs(scale.value - ORIGINAL_SCALE) <= SCALE_EPSILON)
  const zoomed = computed(() => !isOriginal.value)
  const scaleLabel = computed(() => `${scale.value.toFixed(1)}×`)
  const aspectValue = computed(() => {
    const a = Number(toValue(aspect)) || 0
    return a > 0 ? a : 1
  })

  // 图片按 object-fit: contain 后的实际内容尺寸（不含留白），用于计算平移边界
  const fit = computed(() => {
    const cw = stageW.value
    const ch = stageH.value
    if (!cw || !ch) return { w: 0, h: 0 }
    const a = aspectValue.value
    if (a >= cw / ch) return { w: cw, h: cw / a }
    return { w: ch * a, h: ch }
  })

  const imgStyle = computed(() => ({
    transform: `translate3d(${tx.value}px, ${ty.value}px, 0) scale(${scale.value})`,
  }))

  function boundsFor(s) {
    const f = fit.value
    return {
      x: Math.max(0, (f.w * s - stageW.value) / 2),
      y: Math.max(0, (f.h * s - stageH.value) / 2),
    }
  }

  // 非 1:1 且内容超出舞台时才有可平移空间（0.5x~1x 内容完整显示，始终居中）
  const canPan = computed(() => {
    if (isOriginal.value) return false
    const b = boundsFor(scale.value)
    return b.x > 0.5 || b.y > 0.5
  })

  // ---------- 过渡动画 ----------
  function stopAnim() {
    if (animTimer) {
      window.clearTimeout(animTimer)
      animTimer = 0
    }
    animating.value = false
  }

  function animateTo(nextScale, nextX, nextY) {
    stopAnim()
    animating.value = true
    scale.value = nextScale
    tx.value = nextX
    ty.value = nextY
    animTimer = window.setTimeout(() => {
      animTimer = 0
      animating.value = false
    }, ZOOM_ANIM_MS + 40)
  }

  function applyValues(nextScale, nextX, nextY, animate) {
    if (animate) {
      animateTo(nextScale, nextX, nextY)
      return
    }
    stopAnim()
    scale.value = nextScale
    tx.value = nextX
    ty.value = nextY
  }

  /**
   * 松手/惯性结束后的边界归一：
   * - 接近 1:1 吸附回原始比例并居中
   * - 0.5x ~ 1x 居中展示
   * - >1x 限制在可平移边界内，越界部分弹性回弹
   */
  function settle() {
    let nextScale = clamp(scale.value, minScale, maxScale)
    let nextX = tx.value
    let nextY = ty.value
    if (Math.abs(nextScale - ORIGINAL_SCALE) <= SNAP_EPSILON) {
      nextScale = ORIGINAL_SCALE
      nextX = 0
      nextY = 0
    } else if (nextScale < ORIGINAL_SCALE) {
      nextX = 0
      nextY = 0
    } else {
      const b = boundsFor(nextScale)
      nextX = clamp(nextX, -b.x, b.x)
      nextY = clamp(nextY, -b.y, b.y)
    }
    const changed =
      Math.abs(nextScale - scale.value) > 0.001 ||
      Math.abs(nextX - tx.value) > 0.5 ||
      Math.abs(nextY - ty.value) > 0.5
    if (!changed) {
      stopAnim()
      scale.value = nextScale
      tx.value = nextX
      ty.value = nextY
      return
    }
    animateTo(nextScale, nextX, nextY)
  }

  /** 复位到 1:1 原始比例并居中（切图或点击倍率徽标时调用） */
  function reset(animate = false) {
    applyValues(ORIGINAL_SCALE, 0, 0, animate)
  }

  /**
   * 缩放到 nextScale，保持舞台坐标 (px, py) 下的画面焦点不偏移。
   * 缩放目标会被严格限制在 [minScale, maxScale]。
   */
  function zoomTo(nextScale, px = 0, py = 0, animate = false) {
    const target = clamp(nextScale, minScale, maxScale)
    const prev = scale.value
    if (Math.abs(target - prev) < 0.0005) {
      if (!animate) settle()
      return
    }
    if (Math.abs(target - ORIGINAL_SCALE) < 0.0005) {
      applyValues(ORIGINAL_SCALE, 0, 0, animate)
      return
    }
    if (target < ORIGINAL_SCALE) {
      applyValues(target, 0, 0, animate)
      return
    }
    const ratio = target / prev
    const b = boundsFor(target)
    const nextX = clamp(px - (px - tx.value) * ratio, -b.x, b.x)
    const nextY = clamp(py - (py - ty.value) * ratio, -b.y, b.y)
    applyValues(target, nextX, nextY, animate)
  }

  /**
   * 滚轮缩放（以指针位置为焦点）
   * 边界：从放大态缩小 / 从缩小态放大时跨过 1:1 先停在原始比例；接近 1:1 自动吸附
   */
  function handleWheel(e, rect) {
    if (!rect) return false
    let dy = e.deltaY
    if (e.deltaMode === 1) dy *= 32
    else if (e.deltaMode === 2) dy *= rect.height
    if (!dy) return false
    const speed = e.ctrlKey ? 0.01 : 0.0022
    const px = e.clientX - rect.left - rect.width / 2
    const py = e.clientY - rect.top - rect.height / 2
    let target = scale.value * Math.exp(-dy * speed)
    if (scale.value > ORIGINAL_SCALE + SCALE_EPSILON && target < ORIGINAL_SCALE) {
      target = ORIGINAL_SCALE
    } else if (scale.value < ORIGINAL_SCALE - SCALE_EPSILON && target > ORIGINAL_SCALE) {
      target = ORIGINAL_SCALE
    } else if (Math.abs(target - ORIGINAL_SCALE) < SNAP_EPSILON) {
      target = ORIGINAL_SCALE
    }
    zoomTo(target, px, py, false)
    return true
  }

  /** 双击缩放：任意非 1:1 状态 → 还原 1:1；1:1 状态 → 以点击位置放大到 doubleTapScale */
  function toggleZoomAt(clientX, clientY) {
    if (!isOriginal.value) {
      reset(true)
      return
    }
    const el = stageRef?.value
    if (!el) return
    const rect = el.getBoundingClientRect()
    const px = clientX - rect.left - rect.width / 2
    const py = clientY - rect.top - rect.height / 2
    zoomTo(doubleTapScale, px, py, true)
  }

  // ---------- 双指捏合 ----------
  function beginPinch(points, rect) {
    if (!points || points.length < 2 || !rect) return
    stopAnim()
    panState = null
    const [a, b] = points
    const cx = rect.left + rect.width / 2
    const cy = rect.top + rect.height / 2
    pinchState = {
      startScale: scale.value,
      startTx: tx.value,
      startTy: ty.value,
      dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      midX: (a.x + b.x) / 2 - cx,
      midY: (a.y + b.y) / 2 - cy,
      cx,
      cy,
    }
    dragging.value = true
  }

  function movePinch(points) {
    if (!pinchState || !points || points.length < 2) return
    const [a, b] = points
    const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1
    const nextScale = clamp(pinchState.startScale * (dist / pinchState.dist), minScale, maxScale)
    const ix = (pinchState.midX - pinchState.startTx) / pinchState.startScale
    const iy = (pinchState.midY - pinchState.startTy) / pinchState.startScale
    const rawX = (a.x + b.x) / 2 - pinchState.cx - ix * nextScale
    const rawY = (a.y + b.y) / 2 - pinchState.cy - iy * nextScale
    stopAnim()
    scale.value = nextScale
    if (nextScale <= ORIGINAL_SCALE) {
      // 缩小到 1x 以下：内容小于舞台，保持居中
      tx.value = 0
      ty.value = 0
      return
    }
    const bd = boundsFor(nextScale)
    tx.value = rubber(rawX, bd.x, 36)
    ty.value = rubber(rawY, bd.y, 36)
  }

  function endPinch() {
    pinchState = null
    dragging.value = false
    settle()
  }

  // ---------- 单指拖拽平移（仅在非 1:1 且内容超出舞台时生效） ----------
  function beginPan(point) {
    stopAnim()
    pinchState = null
    panState = {
      startX: point?.x ?? 0,
      startY: point?.y ?? 0,
      startTx: tx.value,
      startTy: ty.value,
    }
    dragging.value = canPan.value
  }

  function movePan(point) {
    if (!panState || !point) return
    if (!canPan.value) return
    const dx = point.x - panState.startX
    const dy = point.y - panState.startY
    const bd = boundsFor(scale.value)
    tx.value = rubber(panState.startTx + dx, bd.x, 48)
    ty.value = rubber(panState.startTy + dy, bd.y, 48)
  }

  function endPan() {
    panState = null
    dragging.value = false
    settle()
  }

  /** 舞台尺寸变化：隐藏时归位；缩放中重新收敛到新边界 */
  function handleStageResize(w, h) {
    if (!w || !h) {
      stageW.value = 0
      stageH.value = 0
      reset(false)
      return
    }
    stageW.value = w
    stageH.value = h
    if (zoomed.value) settle()
  }

  function dispose() {
    stopAnim()
    pinchState = null
    panState = null
  }

  return {
    scale,
    tx,
    ty,
    animating,
    dragging,
    isOriginal,
    zoomed,
    canPan,
    scaleLabel,
    imgStyle,
    minScale,
    maxScale,
    boundsFor,
    handleStageResize,
    handleWheel,
    zoomTo,
    reset,
    settle,
    stopAnim,
    toggleZoomAt,
    beginPinch,
    movePinch,
    endPinch,
    beginPan,
    movePan,
    endPan,
    dispose,
  }
}
