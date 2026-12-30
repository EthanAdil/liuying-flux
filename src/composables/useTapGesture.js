/**
 * 单击 / 双击判定模块
 * - onTapStart：抬手立即触发，用于「乐观暂停」等需要 0ms 响应的动作
 * - onTap：延迟 delay 毫秒确认是单击后触发（用于浮层与提示，避免双击时闪现）
 * - onTapCancel：命中双击、滑动或手势取消时回滚 onTapStart 的乐观动作
 * - 手势位移超过点击容差时由协调器调用 cancelPending()，避免滑动过程中误触单击
 */
export function useTapGesture({
  delay = 260,
  doubleTap = true,
  onTap,
  onDoubleTap,
  onTapStart,
  onTapCancel,
} = {}) {
  let timer = 0
  let last = null
  let pending = null

  function clearPending() {
    if (timer) {
      window.clearTimeout(timer)
      timer = 0
    }
    pending = null
    last = null
  }

  function handle(e) {
    const x = e.clientX
    const y = e.clientY
    if (!doubleTap) {
      onTap?.({ x, y })
      return
    }
    const now = performance.now()
    if (timer && last && now - last.time < delay + 80 && Math.hypot(x - last.x, y - last.y) < 44) {
      clearPending()
      onTapCancel?.()
      onDoubleTap?.({ x, y })
      return
    }
    // 立即执行乐观动作，再由延迟确认决定保留或回滚
    onTapStart?.({ x, y })
    pending = { x, y }
    last = { x, y, time: now }
    timer = window.setTimeout(() => {
      timer = 0
      const confirmed = pending
      pending = null
      last = null
      onTap?.({ ...confirmed, x, y })
    }, delay)
  }

  /** 取消尚未触发的单击，并回滚乐观动作 */
  function cancelPending() {
    if (!timer) {
      clearPending()
      return
    }
    clearPending()
    onTapCancel?.()
  }

  /** 组件卸载时使用：清理计时器，不再回滚播放状态 */
  function cancel() {
    clearPending()
  }

  return { handle, cancelPending, cancel }
}
