<script setup>
import { computed, onMounted, ref } from 'vue'
import { useAppStore } from '@/stores/app'
import { useUpdateStore } from '@/stores/update'
import { useToast } from '@/composables/useToast'
import { useCriticalTask } from '@/composables/useCriticalTask'
import { storageUsage } from '@/services/storage'
import { downloadBackup, restoreBackup } from '@/services/backup'
import { db } from '@/services/db'
import { rebuildIndex } from '@/services/search'
import { BUILD_SHORT } from '@/services/version'
import AppIcon from '@/components/AppIcon.vue'

const store = useAppStore()
const updateStore = useUpdateStore()
const { show } = useToast()

const usage = ref({ usage: 0, quota: 0 })
const stats = ref({ images: 0, tags: 0, events: 0, candidates: 0 })
const fileInput = ref(null)
const backupBusy = ref(false)
const confirmRepair = ref(false)

// 备份/恢复期间阻止自动刷新
useCriticalTask('restoring', () => backupBusy.value)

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

const usagePct = computed(() => {
  if (!usage.value.quota) return 0
  return Math.min(100, Math.round((usage.value.usage / usage.value.quota) * 1000) / 10)
})

const persistText = computed(() => {
  switch (store.persistState) {
    case 'granted':
      return '已开启持久化存储，浏览器不会自动清理图库数据'
    case 'denied':
      return '未开启：存储空间紧张时，浏览器可能自动清理数据'
    case 'unsupported':
      return '当前浏览器不支持持久化存储申请'
    default:
      return '尚未申请，建议开启以保护本地图库'
  }
})

function fmt(bytes) {
  if (!bytes) return '—'
  const mb = bytes / 1024 / 1024
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`
}

async function refresh() {
  usage.value = await storageUsage()
  const [events, tags] = await Promise.all([db.allEvents(), db.allTags()])
  stats.value = {
    images: store.images.length,
    tags: tags.length,
    events: events.length,
    candidates: store.images.filter((i) => i.captionStatus === 'candidate').length,
  }
  await store.refreshPersistState()
}

async function requestPersist() {
  const state = await store.ensurePersistentStorage(true)
  await refresh()
  show(state === 'granted' ? '已开启持久化存储' : '浏览器暂未授予，可稍后再试')
}

async function doExport() {
  backupBusy.value = true
  try {
    await downloadBackup()
    show('备份已导出')
  } catch (e) {
    show(e instanceof Error ? e.message : '导出失败')
  } finally {
    backupBusy.value = false
  }
}

function pickRestore() {
  fileInput.value?.click()
}

async function onRestore(e) {
  const file = e.target.files?.[0]
  e.target.value = ''
  if (!file) return
  const ok = window.confirm('恢复备份会覆盖当前数据，确定继续？')
  if (!ok) return
  backupBusy.value = true
  try {
    const r = await restoreBackup(file)
    await store.loadImages()
    await store.loadTags()
    await rebuildIndex()
    await store.resetFeed()
    // 备份可能来自旧版派生资源，恢复后后台按原图升级缩略图
    store.upgradeLegacyAssets()
    await refresh()
    show(`已恢复 ${r.images} 张图片`)
  } catch (err) {
    show(err instanceof Error ? err.message : '恢复失败')
  } finally {
    backupBusy.value = false
  }
}

async function checkUpdate() {
  await updateStore.checkNow()
}

function doRepair() {
  confirmRepair.value = false
  updateStore.repair()
}

onMounted(refresh)
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>设置</h1>
        <div class="sub">数据、存储与备份</div>
      </div>
    </div>

    <div class="card">
      <div class="card-title">
        <AppIcon name="grid" :size="18" />
        数据概览
      </div>
      <div class="stats">
        <div><b>{{ stats.images }}</b><span>图片</span></div>
        <div><b>{{ stats.tags }}</b><span>标签</span></div>
        <div><b>{{ stats.candidates }}</b><span>待配文</span></div>
        <div><b>{{ stats.events }}</b><span>浏览事件</span></div>
      </div>

      <div class="usage-head">
        <span class="muted">存储用量</span>
        <span class="muted">{{ fmt(usage.usage) }} / {{ fmt(usage.quota) }}</span>
      </div>
      <div class="usage-bar"><i :style="{ width: usagePct + '%' }"></i></div>
      <p class="muted small">图片与缩略图保存在本机浏览器的 OPFS，元数据保存在 IndexedDB，不会上传。</p>
    </div>

    <div class="card">
      <div class="card-title">
        <AppIcon name="info" :size="18" />
        存储保护
      </div>
      <div class="persist-row">
        <span class="status" :class="store.persistState">
          {{ store.persistState === 'granted' ? '已开启' : store.persistState === 'denied' ? '未开启' : store.persistState === 'unsupported' ? '不支持' : '未设置' }}
        </span>
        <span class="muted small">{{ persistText }}</span>
      </div>
      <button
        v-if="store.persistState !== 'granted' && store.persistState !== 'unsupported'"
        class="btn ghost block"
        style="margin-top: 12px"
        @click="requestPersist"
      >
        申请持久化存储
      </button>
      <p class="muted small">
        在 Chrome 中，授予持久化存储后，浏览器不会在磁盘紧张时自动清理本站数据；仍建议定期导出备份。
      </p>
    </div>

    <div class="card">
      <div class="card-title">
        <AppIcon name="refresh" :size="18" />
        应用更新
      </div>
      <div class="version-row">
        <span>当前版本</span>
        <b>v{{ updateStore.version }} · {{ BUILD_SHORT }}</b>
      </div>
      <div class="version-row">
        <span>更新状态</span>
        <span class="upd-status" :class="updateStore.status">{{ updateStatusText }}</span>
      </div>
      <div class="row wrap" style="margin-top: 12px">
        <button
          class="btn ghost"
          :disabled="updateStore.checking || updateStore.status === 'applying'"
          @click="checkUpdate"
        >
          <AppIcon name="refresh" :size="15" />
          {{ updateStore.checking ? '检查中…' : '检查更新' }}
        </button>
        <button class="btn outline" @click="confirmRepair = true">修复更新缓存</button>
      </div>
      <div v-if="confirmRepair" class="confirm-bar">
        <span>修复会重新下载应用外壳并清除旧缓存，不会删除图片、标签与设置。</span>
        <div class="row">
          <button class="btn sm danger" @click="doRepair">确定修复</button>
          <button class="btn sm ghost" @click="confirmRepair = false">取消</button>
        </div>
      </div>
      <p class="muted small">
        自动刷新在导入、配文/标签编辑、备份恢复期间会被暂停；连续刷新失败 3 次会暂停当日自动刷新。
      </p>
    </div>

    <div class="card">
      <div class="card-title">
        <AppIcon name="download" :size="18" />
        备份与恢复
      </div>
      <p class="muted small">
        数据只存于当前浏览器，清理浏览器数据会丢失。导出的 JSON 包含图片与元数据，可用于换机或恢复。
      </p>
      <div class="row" style="margin-top: 12px">
        <button class="btn" @click="doExport">
          <AppIcon name="download" :size="16" />
          导出备份
        </button>
        <button class="btn ghost" @click="pickRestore">
          <AppIcon name="upload" :size="16" />
          恢复备份
        </button>
        <input ref="fileInput" type="file" accept="application/json" hidden @change="onRestore" />
      </div>
    </div>

    <div class="card about-card">
      <div class="about-logo">流影 Flux</div>
      <p class="muted small">
        个人自用的图片刷览系统，纯前端、零后端。推荐通过 Chrome 打开使用，可获得完整的导入与存储能力。
      </p>
      <p class="muted small">
        手机可将本站「添加到主屏幕」像 App 一样使用；若桌面版点击「选择图片」没有弹出选择器，
        请长按桌面图标 → 应用信息 → 权限，允许「照片和视频」后重试。
      </p>
    </div>
  </div>
</template>

<style scoped>
.card-title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 15px;
  font-weight: 650;
  margin-bottom: 14px;
  color: var(--text);
}
.card-title .app-icon { color: var(--text-3); }
.stats {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
  margin-bottom: 16px;
}
.stats div {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  padding: 12px 4px;
  border-radius: 12px;
  background: var(--surface-2);
  border: 1px solid var(--line);
}
.stats b { font-size: 19px; font-weight: 750; letter-spacing: 0.3px; }
.stats span { font-size: 11px; color: var(--text-3); }
.usage-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
.usage-bar {
  height: 6px;
  border-radius: 999px;
  background: var(--surface-3);
  overflow: hidden;
  margin-bottom: 10px;
}
.usage-bar i {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--accent), var(--accent-2));
  transition: width 0.3s ease;
}
.small { font-size: 12px; }
.version-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 0;
  font-size: 12.5px;
  color: var(--text-2);
  border-bottom: 1px dashed var(--line);
}
.version-row b { color: var(--text); font-weight: 600; }
.upd-status { color: var(--text-2); }
.upd-status.available, .upd-status.scheduled, .upd-status.critical { color: var(--accent-2); }
.upd-status.failed, .upd-status.locked { color: var(--warn); }
.persist-row { display: flex; align-items: flex-start; gap: 10px; }
.status {
  flex: none;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  background: var(--surface-3);
  color: var(--text-2);
}
.status.granted { background: rgba(47, 214, 165, 0.14); color: var(--success); }
.status.denied { background: rgba(255, 176, 32, 0.12); color: var(--warn); }
.about-card { text-align: center; }
.about-logo {
  font-size: 20px;
  font-weight: 800;
  letter-spacing: 2px;
  margin-bottom: 10px;
  background: linear-gradient(120deg, #fff, #ff8fa3);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.about-card .muted { text-align: left; }
</style>
