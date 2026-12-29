<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useAppStore } from '@/stores/app'
import { useVideoStore } from '@/video/stores/video'
import { formatBytes } from '@/video/media/videoMedia'
import { useToast } from '@/composables/useToast'
import { usePageBack } from '@/composables/usePageBack'
import AppIcon from '@/components/AppIcon.vue'

const store = useAppStore()
const videoStore = useVideoStore()
const { show } = useToast()
const goBack = usePageBack('/settings')

// 媒体存储分类占用：图片原图体积 + 视频独立库占用；视频软上限可在此调整
const imageBytes = computed(() =>
  store.images.reduce((sum, img) => sum + (Number(img?.size) || 0), 0),
)
const totalMediaBytes = computed(() => imageBytes.value + videoStore.totalBytes)
const imageShare = computed(() =>
  totalMediaBytes.value ? Math.min(100, Math.round((imageBytes.value / totalMediaBytes.value) * 100)) : 0,
)
const videoShare = computed(() =>
  totalMediaBytes.value
    ? Math.min(100, Math.round((videoStore.totalBytes / totalMediaBytes.value) * 100))
    : 0,
)
const limitMb = ref(2048)
watch(
  () => videoStore.softLimitBytes,
  (value) => {
    limitMb.value = Math.round(value / 1024 / 1024)
  },
  { immediate: true },
)
function saveVideoLimit() {
  const mb = Number(limitMb.value)
  if (!Number.isFinite(mb) || mb <= 0) {
    show('请输入大于 0 的软上限数值')
    return
  }
  videoStore.setSoftLimit(mb * 1024 * 1024)
  show(`视频软上限已调整为 ${formatBytes(videoStore.softLimitBytes)}`)
}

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

async function requestPersist() {
  const state = await store.ensurePersistentStorage(true)
  await store.refreshPersistState().catch(() => undefined)
  show(state === 'granted' ? '已开启持久化存储' : '浏览器暂未授予，可稍后再试')
}

onMounted(async () => {
  try {
    await store.initialize()
  } catch {
    /* 初始化错误由 App 统一提示 */
  }
  try {
    await videoStore.initialize()
    await videoStore.loadVideos()
  } catch {
    /* 视频库不可用时仍展示持久化状态 */
  }
  await store.refreshPersistState().catch(() => undefined)
})
</script>

<template>
  <div class="page">
    <div class="page-head sub-head">
      <div class="head-left">
        <button class="back-btn" type="button" aria-label="返回" @click="goBack">
          <AppIcon name="arrowLeft" :size="18" />
        </button>
        <div>
          <h1>存储保护</h1>
          <div class="sub">持久化存储状态与申请</div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-title">
        <AppIcon name="shield" :size="18" />
        持久化存储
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
        type="button"
        @click="requestPersist"
      >
        申请持久化存储
      </button>
      <p class="muted small" style="margin-top: 12px">
        在 Chrome 中，授予持久化存储后，浏览器不会在磁盘紧张时自动清理本站数据；仍建议定期导出备份。
      </p>
    </div>

    <div class="card">
      <div class="card-title">
        <AppIcon name="grid" :size="18" />
        媒体存储占用
      </div>
      <div class="usage-row">
        <span>图片（{{ store.images.length }} 张）</span>
        <b>{{ formatBytes(imageBytes) }}</b>
      </div>
      <div class="usage-bar"><i :style="{ width: imageShare + '%' }"></i></div>
      <div class="usage-row">
        <span>视频（{{ videoStore.videos.length }} 个）</span>
        <b>{{ formatBytes(videoStore.totalBytes) }}</b>
      </div>
      <div class="usage-bar video"><i :style="{ width: Math.min(100, videoStore.usageRatio * 100) + '%' }"></i></div>
      <p class="muted small usage-note">
        视频占媒体总量 {{ videoShare }}%，占视频软上限 {{ Math.round(videoStore.usageRatio * 100) }}%；
        软上限仅用于提醒，不会自动删除视频。
      </p>
      <label class="limit-label" for="video-soft-limit">视频软上限（MB）</label>
      <div class="limit-row">
        <input
          id="video-soft-limit"
          v-model.number="limitMb"
          type="number"
          min="100"
          step="100"
          inputmode="numeric"
        />
        <button class="btn ghost sm" type="button" @click="saveVideoLimit">保存</button>
      </div>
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
.small { font-size: 12px; }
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
.usage-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  margin-top: 8px;
  font-size: 12.5px;
  color: var(--text-2);
}
.usage-row b { color: var(--text); font-variant-numeric: tabular-nums; }
.usage-bar {
  height: 5px;
  border-radius: 999px;
  background: var(--surface-3);
  overflow: hidden;
  margin-top: 6px;
}
.usage-bar i {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--accent), var(--accent-2));
}
.usage-bar.video i { background: linear-gradient(90deg, #40c8e0, #5fd3ea); }
.usage-note { margin: 10px 0 12px; line-height: 1.55; }
.limit-label { font-size: 12px; color: var(--text-3); margin-bottom: 6px; }
.limit-row { display: flex; gap: 8px; align-items: center; }
.limit-row input { flex: 1; min-width: 0; }
.limit-row .btn { flex: none; }
</style>
