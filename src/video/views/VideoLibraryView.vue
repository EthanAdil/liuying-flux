<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useToast } from '@/composables/useToast'
import { useDialogFocus } from '@/composables/useDialogFocus'
import { useSideMenu } from '@/composables/useSideMenu'
import AppIcon from '@/components/AppIcon.vue'
import VideoImportSheet from '../components/VideoImportSheet.vue'
import VideoIcon from '../components/VideoIcon.vue'
import VideoTile from '../components/VideoTile.vue'
import { formatBytes } from '../media/videoMedia'
import { useVideoStore } from '../stores/video'

const store = useVideoStore()
const { show } = useToast()
const router = useRouter()
const { open: menuOpen, openMenu } = useSideMenu()

const filter = ref('all') // all | favorite | trash
const showImport = ref(false)
const showCapacity = ref(false)
const capacitySheetRef = ref(null)
const limitMb = ref('')
const LIMIT_PRESETS = [
  { mb: 1024, label: '1 GB' },
  { mb: 2048, label: '2 GB' },
  { mb: 5120, label: '5 GB' },
  { mb: 10240, label: '10 GB' },
]

useDialogFocus(capacitySheetRef, {
  active: () => showCapacity.value,
  onClose: () => {
    showCapacity.value = false
  },
})

const counts = computed(() => ({
  all: store.videos.length,
  favorite: store.favoriteCount,
  trash: store.trash.length,
}))
const scopes = computed(() => [
  { key: 'all', label: '全部', count: counts.value.all },
  { key: 'favorite', label: '收藏', count: counts.value.favorite },
  { key: 'trash', label: '回收站', count: counts.value.trash },
])

const filtered = computed(() => {
  if (filter.value === 'favorite') return store.videos.filter((v) => v.isFavorite)
  if (filter.value === 'trash') return store.trash
  return store.videos
})

const capacityPct = computed(() => Math.min(100, Math.round(store.usageRatio * 100)))

const emptyTitle = computed(() => {
  if (filter.value === 'trash') return counts.value.trash ? '回收站中暂无匹配视频' : '回收站是空的'
  if (filter.value === 'favorite') return '还没有收藏的视频'
  return '还没有视频'
})
const emptyDesc = computed(() => {
  if (filter.value === 'trash') {
    return counts.value.trash ? '' : '删除的视频会先放进回收站，可随时恢复。'
  }
  if (filter.value === 'favorite') return '在视频详情页点击喜欢即可收藏。'
  return '点击右上角「导入」，把本地视频加入视频库后即可播放。'
})

function setFilter(next) {
  filter.value = next
}

function openVideo(video) {
  router.push({
    name: 'video-detail',
    params: { id: video.id },
    query: filter.value === 'favorite' ? { scope: 'favorite' } : {},
  })
}

function openImport() {
  showImport.value = true
}

function openCapacity() {
  limitMb.value = String(Math.round(store.softLimitBytes / 1024 / 1024))
  showCapacity.value = true
}

function saveCapacity() {
  const mb = Number(limitMb.value)
  if (!Number.isFinite(mb) || mb <= 0) {
    show('请输入大于 0 的上限数值')
    return
  }
  store.setSoftLimit(mb * 1024 * 1024)
  showCapacity.value = false
  show(`视频软上限已调整为 ${formatBytes(store.softLimitBytes)}`)
}

onMounted(async () => {
  try {
    await store.initialize()
    // 混合刷图流中可能已修改收藏/删除/压缩，进入视频页时始终刷新一次
    await store.loadVideos()
  } catch (e) {
    show(e instanceof Error ? `视频库加载失败：${e.message}` : '视频库加载失败')
  }
})
</script>

<template>
  <div class="page video-library-page">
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
        <div class="head-title">
          <h1>视频</h1>
          <div class="sub">
            共 {{ counts.all }} 个视频 · 已占用 {{ formatBytes(store.totalBytes) }}
          </div>
        </div>
      </div>
      <div class="head-actions">
        <button class="btn sm" :class="{ outline: store.importing }" type="button" @click="openImport">
          <VideoIcon
            :name="store.importing ? 'spinner' : 'videoPlus'"
            :size="15"
            :class="{ spin: store.importing }"
          />
          {{ store.importing ? `${store.progressPct}%` : '导入' }}
        </button>
      </div>
    </div>

    <!-- 容量占用与软上限（独立于图片存储统计） -->
    <div class="video-cap-card" :class="store.capacityLevel">
      <div class="spread">
        <span class="cap-title">视频存储占用</span>
        <button class="link-btn accent" type="button" @click="openCapacity">调整软上限</button>
      </div>
      <div class="cap-line">
        <b>{{ formatBytes(store.totalBytes) }}</b>
        <span>/ {{ formatBytes(store.softLimitBytes) }}（{{ Math.round(store.usageRatio * 100) }}%）</span>
      </div>
      <div class="cap-bar">
        <i :class="store.capacityLevel" :style="{ width: capacityPct + '%' }"></i>
      </div>
      <p v-if="store.capacityLevel === 'over'" class="cap-hint over">
        已超过软上限：软上限仅作提醒，可调高上限或删除不需要的视频。
      </p>
      <p v-else-if="store.capacityLevel === 'near'" class="cap-hint near">
        已接近软上限，建议清理视频或在导出备份前确认空间。
      </p>
    </div>

    <div class="chips scroll scope-row" aria-label="视频范围">
      <button
        v-for="s in scopes"
        :key="s.key"
        class="chip"
        :class="{ on: filter === s.key }"
        type="button"
        @click="setFilter(s.key)"
      >
        {{ s.label }} {{ s.count }}
      </button>
    </div>

    <template v-if="filtered.length">
      <div class="result-bar">
        <span>{{ filter === 'trash' ? '回收站' : filter === 'favorite' ? '收藏' : '全部视频' }} · {{ filtered.length }} 个</span>
        <span v-if="filter === 'trash'" class="muted-inline">点击可恢复或彻底删除</span>
      </div>
      <div class="media-grid">
        <div v-for="video in filtered" :key="video.id" class="media-cell" @click="openVideo(video)">
          <VideoTile :video="video" />
        </div>
      </div>
    </template>

    <div v-else class="empty-state">
      <span class="es-icon"><VideoIcon :name="filter === 'trash' ? 'refresh' : 'videoPlus'" :size="26" /></span>
      <h3>{{ emptyTitle }}</h3>
      <p v-if="emptyDesc">{{ emptyDesc }}</p>
      <button v-if="filter !== 'all'" class="btn ghost" type="button" @click="setFilter('all')">查看全部视频</button>
      <button v-else class="btn" type="button" @click="openImport">导入视频</button>
    </div>

    <!-- 软上限调整 -->
    <div v-if="showCapacity" class="sheet-mask" @click.self="showCapacity = false">
      <div
        ref="capacitySheetRef"
        class="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="video-cap-title"
        tabindex="-1"
      >
        <div class="sheet-grabber"></div>
        <div class="sheet-head">
          <span id="video-cap-title" class="sheet-title">视频软上限</span>
          <button class="sheet-close" type="button" aria-label="关闭" @click="showCapacity = false">
            <AppIcon name="close" :size="16" />
          </button>
        </div>
        <p class="muted small cap-desc">
          软上限仅用于占用占比提醒，不会自动删除视频；实际可导入空间仍受浏览器存储配额限制。
        </p>
        <div class="limit-row">
          <input
            v-model="limitMb"
            type="number"
            min="100"
            step="100"
            inputmode="numeric"
            aria-label="软上限（MB）"
          />
          <span>MB</span>
        </div>
        <div class="chips preset-row">
          <button
            v-for="preset in LIMIT_PRESETS"
            :key="preset.mb"
            class="chip"
            :class="{ on: Number(limitMb) === preset.mb }"
            type="button"
            @click="limitMb = String(preset.mb)"
          >
            {{ preset.label }}
          </button>
        </div>
        <div class="sheet-actions">
          <button class="btn ghost" type="button" @click="showCapacity = false">取消</button>
          <button class="btn" type="button" @click="saveCapacity">保存</button>
        </div>
      </div>
    </div>

    <!-- 视频导入面板：常驻挂载，关闭面板不打断进行中的导入 -->
    <VideoImportSheet :open="showImport" @close="showImport = false" />
  </div>
</template>

<style scoped>
.video-library-page { padding-bottom: calc(var(--safe-bottom) + 32px); }
.head-title { min-width: 0; }
.head-title .sub { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.head-actions { flex: none; }
.head-actions .spin { animation: video-spin 0.9s linear infinite; }
@keyframes video-spin { to { transform: rotate(360deg); } }

.video-cap-card {
  margin-bottom: 12px;
  padding: 11px 12px;
  border-radius: 14px;
  background: var(--surface);
  border: 1px solid var(--line);
}
.video-cap-card.near { border-color: rgba(255, 176, 32, 0.34); }
.video-cap-card.over { border-color: rgba(255, 77, 109, 0.42); }
.cap-title { font-size: 12.5px; font-weight: 600; color: var(--text-2); }
.cap-line {
  margin-top: 6px;
  font-size: 12px;
  color: var(--text-3);
  display: flex;
  align-items: baseline;
  gap: 5px;
  flex-wrap: wrap;
}
.cap-line b { font-size: 16px; font-weight: 750; color: var(--text); font-variant-numeric: tabular-nums; }
.cap-bar {
  height: 5px;
  border-radius: 999px;
  background: var(--surface-3);
  overflow: hidden;
  margin-top: 8px;
}
.cap-bar i {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--accent), var(--accent-2));
  transition: width 0.2s ease;
}
.cap-bar i.near { background: linear-gradient(90deg, #ffb020, #ff8a3d); }
.cap-bar i.over { background: linear-gradient(90deg, #ff4d6d, #ff2d55); }
.cap-hint { margin: 8px 0 0; font-size: 11.5px; line-height: 1.5; }
.cap-hint.near { color: #ffcf7a; }
.cap-hint.over { color: #ff9aab; }

.scope-row { margin: 0 0 8px; }
.result-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 2px 0 10px;
  font-size: 12px;
  color: var(--text-3);
}
.muted-inline { font-size: 11.5px; color: var(--text-3); }
.small { font-size: 12px; }
.cap-desc { margin: 0 0 12px; }
.limit-row { display: flex; align-items: center; gap: 8px; }
.limit-row input { flex: 1; min-width: 0; }
.limit-row span { flex: none; font-size: 12.5px; color: var(--text-3); }
.preset-row { margin-top: 10px; }
.sheet-actions { display: flex; gap: 8px; margin-top: 16px; }
.sheet-actions .btn { flex: 1; }
</style>
