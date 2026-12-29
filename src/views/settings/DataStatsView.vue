<script setup>
import { computed, onMounted, ref } from 'vue'
import { useAppStore } from '@/stores/app'
import { usePageBack } from '@/composables/usePageBack'
import { storageUsage } from '@/services/storage'
import { computeLibraryStats } from '@/services/insights'
import AppIcon from '@/components/AppIcon.vue'

const store = useAppStore()
const goBack = usePageBack('/settings')

const usage = ref({ usage: 0, quota: 0 })
const stats = ref({ images: 0, tags: 0, events: 0, candidates: 0, views: 0, favorites: 0, usedTags: 0 })
const tagDist = ref([])

const usagePct = computed(() => {
  if (!usage.value.quota) return 0
  return Math.min(100, Math.round((usage.value.usage / usage.value.quota) * 1000) / 10)
})
const topTagCount = computed(() => tagDist.value[0]?.count || 0)

function fmt(bytes) {
  if (!bytes) return '—'
  const mb = bytes / 1024 / 1024
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`
}

function tagBarPct(tag) {
  if (!topTagCount.value) return 0
  return Math.max(4, Math.round((tag.count / topTagCount.value) * 100))
}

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
    const overview = await computeLibraryStats()
    stats.value = overview.stats
    tagDist.value = overview.tagDist
  } catch {
    /* 保留默认统计值 */
  }
}

onMounted(refresh)
</script>

<template>
  <div class="page">
    <div class="page-head sub-head">
      <div class="head-left">
        <button class="back-btn" type="button" aria-label="返回" @click="goBack">
          <AppIcon name="arrowLeft" :size="18" />
        </button>
        <div>
          <h1>数据与统计</h1>
          <div class="sub">图库概览、标签分布与存储用量</div>
        </div>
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
      <div class="stats stats-3">
        <div><b>{{ stats.views }}</b><span>浏览总次数</span></div>
        <div><b>{{ stats.favorites }}</b><span>喜欢</span></div>
        <div><b>{{ stats.usedTags }}</b><span>已用标签</span></div>
      </div>

      <div v-if="tagDist.length" class="tag-dist">
        <div class="usage-head">
          <span class="muted">标签分布（Top {{ tagDist.length }}）</span>
          <span class="muted">图片数</span>
        </div>
        <div v-for="t in tagDist" :key="t.id" class="dist-row">
          <span class="dist-name"><i :style="{ background: t.color }"></i>{{ t.name }}</span>
          <div class="dist-bar"><i :style="{ width: tagBarPct(t) + '%' }"></i></div>
          <span class="dist-count">{{ t.count }}</span>
        </div>
      </div>

      <div class="usage-head">
        <span class="muted">存储用量</span>
        <span class="muted">{{ fmt(usage.usage) }} / {{ fmt(usage.quota) }}</span>
      </div>
      <div class="usage-bar"><i :style="{ width: usagePct + '%' }"></i></div>
      <p class="muted small">图片与缩略图保存在本机浏览器的 OPFS，元数据保存在 IndexedDB，不会上传。</p>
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
  margin-bottom: 12px;
}
.stats.stats-3 { grid-template-columns: repeat(3, 1fr); }
.stats div {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  padding: 10px 4px;
  border-radius: 12px;
  background: var(--surface-2);
  border: 1px solid var(--line);
}
.stats b { font-size: 17px; font-weight: 750; letter-spacing: 0.2px; text-align: center; }
.stats span { font-size: 11px; color: var(--text-3); }
.tag-dist { margin-bottom: 14px; }
.dist-row {
  display: grid;
  grid-template-columns: minmax(72px, 1.1fr) 1.4fr 34px;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
  font-size: 12px;
  color: var(--text-2);
}
.dist-name { display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dist-name i { width: 8px; height: 8px; border-radius: 50%; flex: none; }
.dist-bar { height: 5px; border-radius: 999px; background: var(--surface-3); overflow: hidden; }
.dist-bar i { display: block; height: 100%; border-radius: 999px; background: linear-gradient(90deg, var(--accent), var(--accent-2)); }
.dist-count { text-align: right; font-variant-numeric: tabular-nums; color: var(--text-3); }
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
</style>
