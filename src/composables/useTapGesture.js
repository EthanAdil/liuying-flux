/**
 * 单击 / 双击判定模块
 * - 单击延迟 delay 毫秒触发，用于与双击消歧
 * - 手势位移超过点击容差时由协调器调用 cancelPending()，避免滑动过程中误触单击
 */
export function useTapGesture({ delay = 260, doubleTap = true, onTap, onDoubleTap } = {}) {
  let timer = 0
  let last = null

  function handle(e) {
    const x = e.clientX
    const y = e.clientY
    if (!doubleTap) {
      onTap?.({ x, y })
      return
    }
    const now = performance.now()
    if (timer && last && now - last.time < delay + 80 && Math.hypot(x - last.x, y - last.y) < 44) {
      window.clearTimeout(timer)
      timer = 0
      last = null
      onDoubleTap?.({ x, y })
      return
    }
    last = { x, y, time: now }
    timer = window.setTimeout(() => {
      timer = 0
      last = null
      onTap?.({ x, y })
    }, delay)
  }

  /** 取消尚未触发的单击，并清空双击参照点 */
  function cancelPending() {
    if (timer) {
      window.clearTimeout(timer)
      timer = 0
    }
    last = null
  }

  function cancel() {
    cancelPending()
  }

  return { handle, cancelPending, cancel }
}
