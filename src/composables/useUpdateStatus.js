import { computed } from 'vue'
import { useUpdateStore } from '@/stores/update'

/** 应用更新状态文案与状态胶囊（设置首页与「应用更新」子页共用） */
export function useUpdateStatus() {
  const updateStore = useUpdateStore()

  const updateStatusText = computed(() => {
    switch (updateStore.status) {
      case 'available': return '发现新版本'
      case 'scheduled': return `将在 ${updateStore.countdown} 秒后自动刷新`
      case 'critical': return '等待当前操作完成'
      case 'applying': return '正在刷新…'
      case 'failed': return updateStore.lastError || '上次更新未完成'
      case 'locked': return '今日自动刷新已暂停'
      default:
        if (updateStore.hasPending) return '已推迟刷新'
        return updateStore.locked ? '自动刷新已暂停' : '已是最新'
    }
  })

  const updateBadge = computed(() => {
    const status = updateStore.status
    if (status === 'available') return { text: '发现新版本', tone: 'warn' }
    if (status === 'scheduled') return { text: '待自动刷新', tone: 'warn' }
    if (status === 'critical') return { text: '等待操作完成', tone: 'warn' }
    if (status === 'applying') return { text: '正在刷新', tone: 'warn' }
    if (status === 'failed') return { text: '更新未完成', tone: 'warn' }
    if (status === 'locked') return { text: '已暂停', tone: 'warn' }
    if (updateStore.hasPending) return { text: '已推迟刷新', tone: 'warn' }
    if (updateStore.locked) return { text: '已暂停', tone: 'warn' }
    return { text: '已是最新', tone: 'ok' }
  })

  return { updateStore, updateStatusText, updateBadge }
}
