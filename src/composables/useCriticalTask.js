import { onBeforeUnmount, watch } from 'vue'
import { useUpdateStore } from '@/stores/update'

/**
 * 标记当前处于不可被打断的关键操作：
 * 例如图片导入、配文编辑、标签编辑、备份恢复。
 */
export function useCriticalTask(key, source) {
  const update = useUpdateStore()
  watch(
    source,
    (active) => {
      if (active) update.addGuard(key)
      else update.removeGuard(key)
    },
    { immediate: true },
  )
  onBeforeUnmount(() => update.removeGuard(key))
}
