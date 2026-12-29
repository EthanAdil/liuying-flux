<script setup>
import { computed, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { useAppStore } from '@/stores/app'
import { useSideMenu } from '@/composables/useSideMenu'
import { useUpdateStatus } from '@/composables/useUpdateStatus'
import { storageUsage } from '@/services/storage'
import { DEFAULTS, getRecSettings } from '@/services/recommender'
import { BUILD_SHORT } from '@/services/version'
import AppIcon from '@/components/AppIcon.vue'

const store = useAppStore()
const { open: menuOpen, openMenu } = useSideMenu()
const { updateStore, updateBadge } = useUpdateStatus()

const usage = ref({ usage: 0, quota: 0 })
const rec = ref({ ...DEFAULTS })

const persistBadge = computed(() => {
  switch (store.persistState) {
    case 'granted': return { text: '已开启', tone: 'ok' }
    case 'denied': return { text: '未开启', tone: 'warn' }
    case 'unsupported': return { text: '不支持', tone: 'muted' }
    default: return { text: '未设置', tone: 'muted' }
  }
})
const persistSummary = computed(() => {
  switch (store.persistState) {
    case 'granted': return '已开启持久化存储，浏览器不会自动清理'
    case 'denied': return '未开启：存储紧张时可能被浏览器清理'
    case 'unsupported': return '当前浏览器不支持持久化存储申请'
    default: return '尚未申请，建议开启以保护本地图库'
  }
})

function fmt(bytes) {
  if (!bytes) return ''
  const mb = bytes / 1024 / 1024
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`
}

const dataSummary = computed(() => {
  const parts = [`${store.images.length} 张图片`, `${store.tags.length} 个标签`]
  const size = fmt(usage.value.usage)
  if (size) parts.push(size)
  return parts.join(' · ')
})
const recSummary = computed(
  () => `探索率 ${Math.round((rec.value.epsilon ?? 0) * 100)}% · 权重与节奏 · 效果指标`,
)
const updateSummary = computed(() => `v${updateStore.version} · ${BUILD_SHORT}`)

async function refresh() {
  try {
    await store.initialize()
  } catch {
    /* 初始化错误由 App 统一提示 */
  }
  try {
    usage.value = await storageUsage()
  } catch {
    usage.value = { usage: 0, quota: 0 }
  }
  try {
    rec.value = await getRecSettings()
  } catch {
    rec.value = { ...DEFAULTS }
  }
  await store.refreshPersistState().catch(() => undefined)
}

onMounted(refresh)
</script>

<template>
  <div class="page">
    <div class="page-head sub-head">
      <div class="head-left">
        <button
          class="back-btn"
          type="button"
          aria-label="打开二级菜单"
          :aria-expanded="menuOpen"
          @click="openMenu"
        >
          <AppIcon name="arrowLeft" :size="18" />
        </button>
        <div>
          <h1>设置</h1>
          <div class="sub">推荐、数据与应用</div>
        </div>
      </div>
    </div>

    <div class="settings-group">
      <div class="group-label">浏览与推荐</div>
      <div class="settings-card">
        <RouterLink to="/settings/recommend" class="settings-row">
          <span class="row-icon red"><AppIcon name="sliders" :size="17" /></span>
          <span class="row-text">
            <b>推荐设置</b>
            <small>{{ recSummary }}</small>
          </span>
          <AppIcon name="chevronRight" :size="16" class="row-chev" />
        </RouterLink>
      </div>
    </div>

    <div class="settings-group">
      <div class="group-label">数据与存储</div>
      <div class="settings-card">
        <RouterLink to="/settings/data" class="settings-row">
          <span class="row-icon blue"><AppIcon name="grid" :size="17" /></span>
          <span class="row-text">
            <b>数据与统计</b>
            <small>{{ dataSummary }}</small>
          </span>
          <AppIcon name="chevronRight" :size="16" class="row-chev" />
        </RouterLink>
        <RouterLink to="/settings/backup" class="settings-row">
          <span class="row-icon amber"><AppIcon name="download" :size="17" /></span>
          <span class="row-text">
            <b>备份与恢复</b>
            <small>导出 .fluxbackup · 恢复备份</small>
          </span>
          <AppIcon name="chevronRight" :size="16" class="row-chev" />
        </RouterLink>
        <RouterLink to="/settings/storage" class="settings-row">
          <span class="row-icon green"><AppIcon name="shield" :size="17" /></span>
          <span class="row-text">
            <b>存储保护</b>
            <small>{{ persistSummary }}</small>
          </span>
          <span class="row-side">
            <span class="state-pill" :class="persistBadge.tone">{{ persistBadge.text }}</span>
            <AppIcon name="chevronRight" :size="16" class="row-chev" />
          </span>
        </RouterLink>
      </div>
    </div>

    <div class="settings-group">
      <div class="group-label">应用</div>
      <div class="settings-card">
        <RouterLink to="/settings/update" class="settings-row">
          <span class="row-icon violet"><AppIcon name="refresh" :size="17" /></span>
          <span class="row-text">
            <b>应用更新</b>
            <small>{{ updateSummary }}</small>
          </span>
          <span class="row-side">
            <span class="state-pill" :class="updateBadge.tone">{{ updateBadge.text }}</span>
            <AppIcon name="chevronRight" :size="16" class="row-chev" />
          </span>
        </RouterLink>
        <RouterLink to="/settings/about" class="settings-row">
          <span class="row-icon gray"><AppIcon name="info" :size="17" /></span>
          <span class="row-text">
            <b>关于流影</b>
            <small>流影 Flux · 本地优先的图片刷览</small>
          </span>
          <AppIcon name="chevronRight" :size="16" class="row-chev" />
        </RouterLink>
      </div>
    </div>

    <p class="settings-foot">流影 Flux · v{{ updateStore.version }}<br />纯前端 · 零后端 · 数据只保存在本机</p>
  </div>
</template>

<style scoped>
.settings-group { margin-bottom: 16px; }
.group-label {
  padding: 0 4px 8px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-3);
}
.settings-card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  overflow: hidden;
}
.settings-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px;
  border-bottom: 1px solid var(--line);
  color: var(--text);
  transition: background 0.15s ease;
}
.settings-row:last-child { border-bottom: none; }
.settings-row:active { background: var(--surface-2); }
.row-icon {
  flex: none;
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  border-radius: 11px;
}
.row-icon.red { background: rgba(255, 45, 85, 0.16); color: var(--accent-2); }
.row-icon.blue { background: rgba(64, 200, 224, 0.14); color: #5fd3ea; }
.row-icon.amber { background: rgba(255, 176, 32, 0.14); color: #ffc45c; }
.row-icon.green { background: rgba(47, 214, 165, 0.13); color: #55e2b9; }
.row-icon.violet { background: rgba(191, 90, 242, 0.15); color: #cd8bff; }
.row-icon.gray { background: var(--surface-2); color: var(--text-2); }
.row-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.row-text b { font-size: 14px; font-weight: 650; color: var(--text); }
.row-text small {
  font-size: 11.5px;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.row-side { flex: none; display: flex; align-items: center; gap: 6px; }
.row-chev { flex: none; color: var(--text-3); }
.state-pill {
  flex: none;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid transparent;
  font-size: 10.5px;
  line-height: 1.4;
  white-space: nowrap;
}
.state-pill.ok { background: rgba(47, 214, 165, 0.12); border-color: rgba(47, 214, 165, 0.28); color: var(--success); }
.state-pill.warn { background: rgba(255, 176, 32, 0.12); border-color: rgba(255, 176, 32, 0.3); color: var(--warn); }
.state-pill.muted { background: var(--surface-3); color: var(--text-3); }
.settings-foot {
  margin: 22px 0 0;
  text-align: center;
  font-size: 11px;
  line-height: 1.7;
  color: var(--text-3);
}
</style>
