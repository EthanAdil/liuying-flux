<script setup>
import { onMounted, ref } from 'vue'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import { storageUsage } from '@/services/storage'
import { downloadBackup, restoreBackup } from '@/services/backup'
import { db } from '@/services/db'

const store = useAppStore()
const { show } = useToast()
const usage = ref({ usage: 0, quota: 0 })
const stats = ref({ images: 0, tags: 0, events: 0, candidates: 0 })
const fileInput = ref(null)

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
}

async function doExport() {
  try {
    await downloadBackup()
    show('备份已导出')
  } catch (e) {
    show(e instanceof Error ? e.message : '导出失败')
  }
}

async function onRestore(e) {
  const file = e.target.files?.[0]
  if (!file) return
  if (!window.confirm('恢复备份会覆盖当前数据，确定继续？')) return
  try {
    const r = await restoreBackup(file)
    await store.initialize()
    await refresh()
    show(`已恢复 ${r.images} 张图片`)
  } catch (err) {
    show(err instanceof Error ? err.message : '恢复失败')
  }
  e.target.value = ''
}

onMounted(refresh)
</script>

<template>
  <div class="page">
    <div class="card">
      <h2>数据统计</h2>
      <div class="stats">
        <div><b>{{ stats.images }}</b><span>图片</span></div>
        <div><b>{{ stats.tags }}</b><span>标签</span></div>
        <div><b>{{ stats.candidates }}</b><span>待配文</span></div>
        <div><b>{{ stats.events }}</b><span>浏览事件</span></div>
      </div>
      <p class="muted">已用 {{ fmt(usage.usage) }} / 配额 {{ fmt(usage.quota) }}</p>
    </div>

    <div class="card">
      <h2>备份与恢复</h2>
      <p class="muted">数据只存于本浏览器，清理浏览器数据会丢失。请定期导出备份保存。</p>
      <div class="row">
        <button class="btn" @click="doExport">导出备份</button>
        <input ref="fileInput" type="file" accept="application/json" hidden @change="onRestore" />
        <button class="btn ghost" @click="fileInput?.click()">恢复备份</button>
      </div>
    </div>

    <div class="card">
      <h2>关于</h2>
      <p class="muted">流影 Flux — 个人自用的类抖音图片刷览系统。纯前端，图片不上传。</p>
      <p class="muted">手机浏览器可将本站「添加到主屏幕」像 App 一样使用。</p>
      <p class="muted">
        若桌面版（PWA）点击「选择图片」没有弹出选择器：请长按桌面图标 → 应用信息 → 权限，
        允许「照片和视频」后重试；或改用 Chrome / Edge 打开本站导入（数据只保存在对应浏览器内）。
      </p>
    </div>
  </div>
</template>

<style scoped>
.page { height: 100%; overflow-y: auto; padding: 16px; }
.card { background: #16161a; border: 1px solid rgba(255,255,255,.07); border-radius: 14px; padding: 16px; margin-bottom: 16px; }
h2 { margin: 0 0 12px; font-size: 18px; }
.stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 12px; }
.stats div { background: rgba(255,255,255,.05); border-radius: 10px; padding: 12px 4px; text-align: center; display: flex; flex-direction: column; gap: 4px; }
.stats b { font-size: 20px; }
.stats span { font-size: 11px; color: #888; }
.muted { color: #888; font-size: 13px; line-height: 1.6; }
</style>
