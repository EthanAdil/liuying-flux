import { nextTick, onBeforeUnmount, onMounted, watch } from 'vue'

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

/**
 * 弹层可访问性：焦点圈定、Esc 关闭、关闭后焦点归还触发元素。
 * 适用于 v-if 挂载的弹层（active 缺省视为 true）或常驻但按条件打开的弹层（传入 active getter）。
 */
export function useDialogFocus(rootRef, { active, onClose, initialFocus } = {}) {
  let prevActive = null
  let attached = false
  const isActive = () => {
    if (typeof active === 'function') return !!active()
    if (active === undefined) return true
    return !!active
  }

  function focusables() {
    const root = rootRef?.value
    if (!root) return []
    return Array.from(root.querySelectorAll(FOCUSABLE)).filter(
      (el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true',
    )
  }

  function onKeydown(e) {
    if (!isActive()) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose?.()
      return
    }
    if (e.key !== 'Tab') return
    const list = focusables()
    if (!list.length) {
      e.preventDefault()
      rootRef?.value?.focus?.({ preventScroll: true })
      return
    }
    const first = list[0]
    const last = list[list.length - 1]
    if (e.shiftKey && (document.activeElement === first || !rootRef.value?.contains(document.activeElement))) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && (document.activeElement === last || !rootRef.value?.contains(document.activeElement))) {
      e.preventDefault()
      first.focus()
    }
  }

  function attach() {
    if (attached || typeof document === 'undefined') return
    attached = true
    prevActive = document.activeElement
    document.addEventListener('keydown', onKeydown, true)
    nextTick(() => {
      if (!attached) return
      const target = initialFocus?.() || focusables()[0] || rootRef?.value
      target?.focus?.({ preventScroll: true })
    })
  }

  function detach() {
    if (!attached) return
    attached = false
    document.removeEventListener('keydown', onKeydown, true)
    if (prevActive && typeof prevActive.focus === 'function') {
      prevActive.focus({ preventScroll: true })
    }
    prevActive = null
  }

  watch(isActive, (on) => (on ? attach() : detach()), { immediate: true })
  onMounted(() => {
    if (isActive()) attach()
  })
  onBeforeUnmount(detach)
}
