<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '@/stores/app'
import { useVideoStore } from '@/video/stores/video'
import { useToast } from '@/composables/useToast'
import { formatBytes } from '@/video/media/videoMedia'
import {
  classifyShareRecords,
  clearShareBatch,
  loadLatestShareBatch,
  shareRecordToFile,
} from '@/services/shareTarget'
import AppIcon from '@/components/AppIcon.vue'

const router = useRouter()
const store = useAppStore()
const videoStore = useVideoStore()
const { show } = useToast()

const loading = ref(true)
const busy = ref(false)
const error = ref('')
const batchId = ref('')
const items = ref([])
const objectUrls = new Map()

const selected = computed(() => items.value.filter((i) => i.selected && i.supported))
const unsupportedCount = computed(() => items.value.filter((i) => !i.supported).length)
const totalBytes = computed(() => selected.value.reduce((sum, i) => sum + (i.size || 0), 0))

function toggle(item) {
  if (!item.supported) return
  item.selected = !item.selected
}

function selectAll(value) {
  for (const item of items.value) {
    if (item.supported) item.selected = value
  }
}

async function load() {
  try {
    const batch = await loadLatestShareBatch()
    if (!batch?.records?.length) {
      error.value = '没有待确认的分享内容；如系统分享未生效，请使用图库页或视频页的应用内导入。'
      return
    }
    batchId.value = batch.batchId
    items.value = classifyShareRecords(batch.records).map((item) => {
      const url = URL.createObjectURL(item.blob)
      objectUrls.set(item.id, url)
      return { ...item, url }
    })
  } catch (e) {
    error.value = e instanceof Error ? e.message : '读取分享内容失败'
  } finally {
    loading.value = false
  }
}

async function finish() {
  await clearShareBatch(batchId.value).catch(() => undefined)
  router.replace('/')
}

async function confirm() {
  if (busy.value || !selected.value.length) return
  busy.value = true
  const chosen = [...selected.value]
  try {
    const images = []
    const videos = []
    for (const item of chosen) {
      const file = shareRecordToFile(item)
      if (item.mediaType === 'video') videos.push(file)
      else images.push(file)
    }
    let imageCount = 0
    let videoCount = 0
    let failed = 0
    if (images.length) {
      const r = await store.importPicked(images)
      imageCount = r?.imported || 0
      failed += r?.failed || 0
    }
    if (videos.length) {
      await videoStore.initialize().catch(() => undefined)
      const r = await videoStore.importVideos(videos)
      videoCount = r?.imported || 0
      failed += r?.failed || 0
    }
    show(
      `已入库图片 ${imageCount} 张、视频 ${videoCount} 个${failed ? `，失败 ${failed} 个` : ''}` +
        (unsupportedCount.value ? `；已忽略 ${unsupportedCount.value} 个不支持的文件` : ''),
    )
    await finish()
  } catch (e) {
    show(e instanceof Error ? e.message : '分享入库失败')
  } finally {
    busy.value = false
  }
}

async function cancel() {
  if (busy.value) return
  show('已取消分享导入')
  await finish()
}

onMounted(load)
onBeforeUnmount(() => {
  for (const url of objectUrls.values()) URL.revokeObjectURL(url)
  objectUrls.clear()
})
</script>

<template>
  <div class="page share-page">
    <div class="page-head sub-head">
      <div class="head-left">
        <button class="back-btn" type="button" aria-label="取消并返回" @click="cancel">
          <AppIcon name="arrowLeft" :size="18" />
        </button>
        <div>
          <h1>分享预览</h1>
          <div class="sub">确认后才会入库，取消不会保存任何内容</div>
        </div>
      </div>
    </div>

    <div v-if="loading" class="state">正在读取分享内容…</div>
    <div v-else-if="error" class="state">
      <p>{{ error }}</p>
      <button class="btn" type="button" @click="router.replace('/')">返回主页</button>
    </div>
    <template v-else>
      <div class="bar">
        <span class="muted">共 {{ items.length }} 个 · 已选 {{ selected.length }} 个（{{ formatBytes(totalBytes) }}）</span>
        <div class="bar-actions">
          <button class="link-btn" type="button" @click="selectAll(true)">全选</button>
          <button class="link-btn" type="button" @click="selectAll(false)">清空</button>
        </div>
      </div>

      <div class="grid">
        <button
          v-for="item in items"
          :key="item.id"
          type="button"
          class="card"
          :class="{ on: item.selected, off: !item.supported }"
          :disabled="!item.supported || busy"
          @click="toggle(item)"
        >
          <div class="thumb">
            <img v-if="item.mediaType === 'image'" :src="item.url" :alt="item.name" />
            <video v-else :src="item.url" muted playsinline preload="metadata"></video>
            <span class="kind">{{ item.mediaType === 'video' ? '视频' : '图片' }}</span>
            <span v-if="item.selected" class="check"><AppIcon name="check" :size="14" /></span>
          </div>
          <div class="meta">
            <span class="name">{{ item.name }}</span>
            <span class="size">{{ item.supported ? formatBytes(item.size) : item.reason }}</span>
          </div>
        </button>
      </div>

      <p v-if="unsupportedCount" class="warn">
        已自动忽略 {{ unsupportedCount }} 个不支持的文件；HEIC / HEIF 请转换为 JPG / PNG 后在应用内导入。
      </p>

      <div class="footer">
        <button class="btn ghost" type="button" :disabled="busy" @click="cancel">取消</button>
        <button class="btn" type="button" :disabled="busy || !selected.length" @click="confirm">
          {{ busy ? '正在入库…' : `确认入库（${selected.length}）` }}
        </button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.share-page {
  display: flex;
  flex-direction: column;
  min-height: 100%;
  padding-bottom: calc(76px + var(--safe-bottom));
}
.state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  padding: 64px 24px;
  color: var(--text-3);
  font-size: 13px;
  text-align: center;
}
.bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px;
  font-size: 12px;
}
.bar-actions { display: flex; gap: 12px; }
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
  gap: 10px;
  padding: 0 14px;
}
.card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px;
  border: 1px solid var(--glass-border);
  border-radius: 14px;
  background: var(--glass);
  color: var(--text);
  text-align: left;
  cursor: pointer;
}
.card.on { border-color: var(--accent); background: var(--accent-soft); }
.card.off { opacity: 0.45; cursor: not-allowed; }
.thumb {
  position: relative;
  aspect-ratio: 1;
  border-radius: 10px;
  overflow: hidden;
  background: #111;
}
.thumb img,
.thumb video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.kind {
  position: absolute;
  left: 6px;
  bottom: 6px;
  padding: 2px 6px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.62);
  color: #fff;
  font-size: 10px;
}
.check {
  position: absolute;
  right: 6px;
  top: 6px;
  display: inline-flex;
  padding: 3px;
  border-radius: 50%;
  background: var(--accent);
  color: #fff;
}
.meta { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.name {
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.size { font-size: 10.5px; color: var(--text-3); }
.warn {
  margin: 14px 14px 0;
  padding: 8px 10px;
  border-radius: 10px;
  background: rgba(255, 176, 32, 0.1);
  border: 1px solid rgba(255, 176, 32, 0.32);
  color: var(--warn);
  font-size: 11.5px;
  line-height: 1.55;
}
.footer {
  display: flex;
  gap: 10px;
  padding: 16px 14px 0;
  margin-top: auto;
}
.footer .btn { flex: 1; }
</style>
