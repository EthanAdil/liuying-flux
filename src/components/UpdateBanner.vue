<script setup>
import { computed } from 'vue'
import { useUpdateStore } from '@/stores/update'
import AppIcon from '@/components/AppIcon.vue'

const update = useUpdateStore()

const visible = computed(() =>
  ['available', 'scheduled', 'critical', 'applying', 'failed', 'locked'].includes(update.status),
)

const title = computed(() => {
  switch (update.status) {
    case 'available': return '发现新版本'
    case 'scheduled': return `将在 ${update.countdown} 秒后自动刷新`
    case 'critical': return '新版本已就绪'
    case 'applying': return '正在切换到新版本…'
    case 'failed': return '更新未完成'
    case 'locked': return '今日自动刷新已暂停'
    default: return ''
  }
})

const desc = computed(() => {
  switch (update.status) {
    case 'available': return '刷新后即可使用最新内容'
    case 'scheduled': return '可稍后手动刷新，不会打断当前浏览'
    case 'critical': return '完成当前操作后即可安全刷新'
    case 'applying': return '页面即将自动重新加载'
    case 'failed': return update.lastError || '已保留当前版本，可稍后重试'
    case 'locked': return '连续刷新失败 3 次，可在设置中手动检查'
    default: return ''
  }
})
</script>

<template>
  <Transition name="upd">
    <div v-if="visible" class="update-banner" role="status">
      <span class="upd-icon" :class="{ spin: update.status === 'applying' }">
        <AppIcon name="refresh" :size="18" />
      </span>
      <div class="upd-text">
        <b>{{ title }}</b>
        <span>{{ desc }}</span>
      </div>
      <div class="upd-actions">
        <template v-if="update.status === 'applying'">
          <span class="upd-wait">请稍候</span>
        </template>
        <template v-else-if="update.status === 'locked'">
          <button class="btn xs ghost" @click="update.defer()">稍后</button>
          <button class="btn xs" @click="update.apply(false)">手动刷新</button>
        </template>
        <template v-else-if="update.status === 'failed'">
          <button class="btn xs ghost" @click="update.defer()">关闭</button>
          <button class="btn xs" @click="update.apply(false)">重试</button>
        </template>
        <template v-else>
          <button class="btn xs ghost" @click="update.defer()">稍后</button>
          <button class="btn xs" @click="update.apply(false)">立即刷新</button>
        </template>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.update-banner {
  position: fixed;
  left: var(--bottom-inset);
  right: var(--bottom-inset);
  bottom: var(--content-bottom);
  max-width: var(--bottom-max-w);
  margin: 0 auto;
  min-height: var(--tabbar-h);
  z-index: 40;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--bottom-radius);
  background: rgba(24, 24, 30, 0.97);
  border: 1px solid var(--line-strong);
  box-shadow: var(--shadow-lg);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
}
.upd-icon {
  flex: none;
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  border-radius: 10px;
  background: var(--accent-soft);
  color: var(--accent);
}
.upd-icon.spin :deep(.app-icon) { animation: upd-spin 1s linear infinite; }
.upd-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.upd-text b { font-size: 13px; font-weight: 650; color: var(--text); }
.upd-text span {
  font-size: var(--bottom-font-sm);
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.upd-actions { flex: none; display: flex; align-items: center; gap: 6px; }
.upd-wait { font-size: var(--bottom-font-sm); color: var(--text-3); }
.upd-enter-active, .upd-leave-active { transition: opacity 0.18s ease, transform 0.18s ease; }
.upd-enter-from, .upd-leave-to { opacity: 0; transform: translateY(10px); }
@keyframes upd-spin { to { transform: rotate(360deg); } }
@media (max-width: 380px) {
  .upd-text span { display: none; }
  .upd-actions .btn { padding: 5px 9px; }
}
</style>
