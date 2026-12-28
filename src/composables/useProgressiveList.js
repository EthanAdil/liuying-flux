import { computed, onBeforeUnmount, ref, watch } from 'vue'

/** 渐进渲染：大列表先渲染前 N 条，滚动到底部/点击加载更多后再追加 */
export function useProgressiveList(listRef, { pageSize = 60, resetKey } = {}) {
  const limit = ref(pageSize)
  const shown = computed(() => (listRef.value || []).slice(0, limit.value))
  const hasMore = computed(() => (listRef.value || []).length > limit.value)

  function loadMore() {
    if (hasMore.value) limit.value += pageSize
  }
  function reset() {
    limit.value = pageSize
  }
  if (resetKey !== undefined) {
    watch(resetKey, reset)
  }
  return { limit, shown, hasMore, loadMore, reset }
}

/** 将元素 ref 绑定为“进入视口即触发”的观察哨兵 */
export function useInfiniteSentinel(elRef, onVisible, { rootMargin = '320px' } = {}) {
  let observer = null
  function bind(el) {
    observer?.disconnect()
    observer = null
    if (!el || typeof IntersectionObserver === 'undefined') return
    observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onVisible()
      },
      { rootMargin },
    )
    observer.observe(el)
  }
  watch(elRef, bind)
  onBeforeUnmount(() => observer?.disconnect())
}
