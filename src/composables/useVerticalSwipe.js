/**
 * 上下滑动切图手势模块（与缩放逻辑完全独立）
 * - 仅负责位移采样、方向判定与阈值判断，不直接修改图片或缩放状态
 * - 通过 isEnabled 注入互斥条件：非 1:1 缩放比例时禁用切图
 */
export const SWIPE_THRESHOLD = 10 // 触发上下切图的最小垂直位移（px）
export const TAP_SLOP = 6 // 超过该位移不再视为点击

export function useVerticalSwipe({ threshold = SWIPE_THRESHOLD, isEnabled = () => true } = {}) {
  let gesture = null

  function start(e) {
    if (!e) return
    gesture = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      time: performance.now(),
      cancelled: false,
    }
  }

  /**
   * 采样位移，供协调器判断是否超出点击容差（用于取消待触发的单击）。
   * 返回 { dx, dy, slopPassed } 或 null。
   */
  function move(e) {
    if (!gesture || gesture.id !== e.pointerId) return null
    const dx = e.clientX - gesture.x
    const dy = e.clientY - gesture.y
    return { dx, dy, slopPassed: Math.hypot(dx, dy) > TAP_SLOP }
  }

  /**
   * 结束手势并给出判定结果：
   * - { type: 'swipe', dir: 'next' | 'prev', distance } 垂直位移达到阈值
   * - { type: 'blocked' } 达到滑动阈值但当前缩放比例非 1:1（互斥禁用）
   * - { type: 'tap' } 位移在点击容差内
   * - { type: 'none' } 其他（水平滑动、介于点击容差与滑动阈值之间）
   */
  function end(e) {
    const g = gesture
    gesture = null
    if (!g || g.id !== e.pointerId || g.cancelled) return null
    const dx = e.clientX - g.x
    const dy = e.clientY - g.y
    const absX = Math.abs(dx)
    const absY = Math.abs(dy)
    const verticalDominant = absY > absX

    if (absY >= threshold && verticalDominant) {
      // 互斥边界二次校验：手势进行中缩放状态发生变化时禁止切图
      if (!isEnabled()) return { type: 'blocked' }
      return { type: 'swipe', dir: dy < 0 ? 'next' : 'prev', distance: absY }
    }
    if (Math.hypot(dx, dy) <= TAP_SLOP) return { type: 'tap' }
    return { type: 'none' }
  }

  function cancel() {
    if (gesture) {
      gesture.cancelled = true
      gesture = null
    }
  }

  return {
    start,
    move,
    end,
    cancel,
    threshold,
    isActive: () => gesture !== null,
  }
}
