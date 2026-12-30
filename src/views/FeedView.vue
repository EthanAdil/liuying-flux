<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAppStore } from '@/stores/app'
import { useVideoStore } from '@/video/stores/video'
import { useToast } from '@/composables/useToast'
import { buildPreloadPaths, getDeviceMemory } from '@/composables/useFeedPreload'
import { useFeedController } from '@/composables/useFeedController'
import { isVideoFeedKey, videoFeedKey, videoIdFromFeedKey } from '@/services/media/feedKeys'
import CaptionOverlay from '@/components/CaptionOverlay.vue'
import ImageDetailSheet from '@/components/ImageDetailSheet.vue'
import PreloadImage from '@/components/PreloadImage.vue'
import AppIcon from '@/components/AppIcon.vue'
import LikeHeart from '@/components/LikeHeart.vue'
import HeartBurst from '@/components/HeartBurst.vue'
import MediaStage from '@/components/MediaStage.vue'
import { useCriticalTask } from '@/composables/useCriticalTask'
import { prefetchVideoUrl } from '@/video/composables/useVideoUrl'
import { readFile } from '@/services/storage'
import { imageExtensionOfMime } from '@/services/media/image'
import { captureVideoFrame, downloadImageBlob, fileStem } from '@/services/media/snapshot'

const store = useAppStore()
const videoStore = useVideoStore()
const { show } = useToast()

// 默认沉浸式全屏展示，切图保持隐藏，仅单击画面显隐浮层
const chromeVisible = ref(false)
const sheetOpen = ref(false)
const sheetEdit = ref(false)
const sheetFocus = ref('')
// 详情弹层打开时暂停视频播放，同时阻止自动刷新避免丢失正在编辑的配文
useCriticalTask('editing', () => sheetOpen.value)
const bursts = ref([])
let burstSeq = 0

// 首次进入的手势引导
const HINT_KEY = 'flux.feed.hint.v4'
const hintVisible = ref(false)
let hintTimer = 0

function dismissHint() {
  if (!hintVisible.value) return
  hintVisible.value = false
  window.clearTimeout(hintTimer)
  localStorage.setItem(HINT_KEY, '1')
}

function openSheet(edit = false, focus = '') {
  sheetEdit.value = edit
  sheetFocus.value = focus
  sheetOpen.value = true
}

function closeSheet() {
  sheetOpen.value = false
  sheetEdit.value = false
  sheetFocus.value = ''
}

// 刷图控制器（S7 抽取）：当前媒体解析、切图/回看、模式切换、pendingFeed 消费与事件上报
const controller = useFeedController({
  store,
  videoStore,
  show,
  hooks: {
    onBeforeSwitch: () => {
      dismissHint()
      closeSheet()
      chromeVisible.value = false
    },
    onSwitched: () => {
      loadTags()
    },
  },
})
const {
  activeId,
  navDir,
  viewSeq,
  activeMedia,
  total,
  position,
  activeReason,
  setActive,
  onVideoProgress,
  advance,
  goBack,
  onPhotoSwipe,
  toggleMode,
} = controller

const activeTags = ref([])
const activeTagObjects = computed(() =>
  store.tags.filter((t) => activeTags.value.includes(t.id)),
)
const feedModeLabel = computed(() => (store.feedMode === 'personal' ? '个性推荐' : '随机刷图'))

/** 保存当前画面：图片保存当前原图，视频保存当前帧为 PNG；PWA 受限时给出可读兜底 */
async function saveCurrentFrame() {
  const m = activeMedia.value
  if (!m) return
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
  try {
    if (m.mediaType === 'video') {
      await captureVideoFrame(undefined, `${fileStem(m.originalName || 'flux-video')}-${stamp}.png`)
      show('已保存当前画面')
    } else if (m.fileHandle) {
      const ext = imageExtensionOfMime(m.mime) || 'jpg'
      const blob = await readFile(m.fileHandle)
      downloadImageBlob(blob, `${fileStem(m.originalName || 'flux-image')}-${stamp}.${ext}`)
      show('已保存当前画面')
    } else {
      show('当前图片暂无法直接保存，请长按图片保存')
    }
  } catch (e) {
    show(e instanceof Error ? e.message : '保存当前画面失败，请长按图片保存')
  }
}

// 预加载：仅按图片路径预热，视频只展示封面不预读大文件
const imagesById = computed(() => new Map(store.images.map((img) => [img.id, img])))
const preloadPaths = computed(() => {
  if (!activeMedia.value) return []
  const idx = store.feed.indexOf(activeMedia.value.id)
  if (idx < 0) return []
  return buildPreloadPaths({
    activeIndex: idx,
    feedIds: store.feed,
    imagesById: imagesById.value,
    deviceMemory: getDeviceMemory(),
  })
})

function onPhotoZoom() {
  controller.markZoom()
}

let tagSeq = 0
async function loadTags() {
  const my = ++tagSeq
  if (activeId.value == null) {
    activeTags.value = []
    return
  }
  const ids = isVideoFeedKey(activeId.value)
    ? await videoStore.tagsForVideo(videoIdFromFeedKey(activeId.value))
    : await store.tagsForImage(activeId.value)
  if (my === tagSeq) activeTags.value = ids
}

async function onKey(e) {
  if (e.key === 'Escape' && sheetOpen.value) {
    closeSheet()
    return
  }
  const tag = e.target?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target?.isContentEditable) return
  if (sheetOpen.value) return
  if (e.key === 'ArrowDown' || e.key === 'PageDown') await advance()
  if (e.key === 'ArrowUp' || e.key === 'PageUp') await goBack()
}

function spawnBurst(x, y) {
  const id = ++burstSeq
  bursts.value.push({ id, x, y })
  window.setTimeout(() => {
    bursts.value = bursts.value.filter((b) => b.id !== id)
  }, 920)
}

// 图片单击显隐浮层；视频单击暂停并显浮层、继续播放则隐浮层；双击喜欢；1x 下上下滑动切图
function onPhotoTap({ paused } = {}) {
  if (sheetOpen.value) return
  if (activeMedia.value?.mediaType === 'video' && paused != null) {
    chromeVisible.value = !!paused
    return
  }
  chromeVisible.value = !chromeVisible.value
}

function onPhotoDoubleTap({ x, y }) {
  if (sheetOpen.value) return
  spawnBurst(x, y)
  if (activeMedia.value && !activeMedia.value.isFavorite) toggleFav()
}

async function setTags(ids) {
  if (activeId.value == null) return
  if (isVideoFeedKey(activeId.value)) {
    await videoStore.setVideoTags(videoIdFromFeedKey(activeId.value), ids)
  } else {
    await store.setImageTags(activeId.value, ids)
  }
  activeTags.value = ids
}

async function confirmCaption(text) {
  const media = activeMedia.value
  if (!media) return
  if (media.mediaType === 'video') await videoStore.saveCaption(media.mediaId, text)
  else await store.confirmCaption(media.id, text)
  show('配文已保存')
}

async function updateSource(url) {
  const media = activeMedia.value
  if (!media) return
  try {
    if (media.mediaType === 'video') await videoStore.saveSource(media.mediaId, url)
    else await store.updateSource(media.id, url)
    show('来源已保存')
  } catch (e) {
    show(e instanceof Error ? e.message : '保存失败')
  }
}

async function toggleFav() {
  const media = activeMedia.value
  if (!media) return
  try {
    if (media.mediaType === 'video') await videoStore.toggleFavorite(media.mediaId)
    else await store.toggleFavorite(media.id)
  } catch (e) {
    show(e instanceof Error ? e.message : '操作失败')
  }
}

// 重载图片/视频库并重建队列：既用于双击底栏「刷图」，也用于应用冷启动首次加载
let refreshing = false
async function refreshFromNav({ silent = false } = {}) {
  if (refreshing) return
  refreshing = true
  try {
    await store.initialize()
    await Promise.all([store.loadImages(), store.loadTags()])
    await videoStore.initialize()
    await videoStore.loadVideos()
    store.syncExternalFeedKeys(videoStore.videos.map((v) => videoFeedKey(v.id)))
    await store.resetFeed(store.feedMode)
    setActive(store.nextImage() ?? null)
    chromeVisible.value = false
    await loadTags()
    if (!silent) show(activeId.value == null ? '已刷新，暂无内容' : '已刷新刷图队列')
  } catch {
    show('刷新失败，请重试')
  } finally {
    refreshing = false
  }
}
function onNavRefresh(e) {
  if (e.detail?.path === '/') refreshFromNav()
}

onMounted(async () => {
  window.addEventListener('keydown', onKey)
  window.addEventListener('flux:nav-refresh', onNavRefresh)
  try {
    await store.initialize()
  } catch {
    /* 初始化错误由 App 统一提示 */
  }
  try {
    await videoStore.initialize()
    await videoStore.loadVideos()
  } catch {
    /* 视频库不可用时仍可刷图片 */
  }
  store.syncExternalFeedKeys(videoStore.videos.map((v) => videoFeedKey(v.id)))
  const fromPending = controller.initFromPendingOrFeed()
  if (!fromPending) {
    // PWA 独立应用打开时默认进入刷图主页，冷启动首屏可能读不到本机已有数据；
    // 直接复用双击刷新那条已验证的完整重载链路，无需用户手动刷新
    await refreshFromNav({ silent: true })
  } else {
    await loadTags()
  }
  if (!localStorage.getItem(HINT_KEY)) {
    hintVisible.value = true
    hintTimer = window.setTimeout(dismissHint, 4200)
  }
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('flux:nav-refresh', onNavRefresh)
  window.clearTimeout(hintTimer)
})
// 预热队列中的前后视频及封面（上下滑可直接复用对象 URL，减少等待与黑屏）
watch([activeId, () => store.feed.length], () => {
  const idx = store.feed.indexOf(activeId.value ?? -1)
  const neighbors = idx >= 0 ? [store.feed[idx + 1], store.feed[idx - 1]] : [store.feed[0]]
  for (const id of neighbors) {
    if (!isVideoFeedKey(id)) continue
    const rec = videoStore.records.find((v) => v.id === videoIdFromFeedKey(id))
    if (rec?.fileHandle) prefetchVideoUrl(rec.fileHandle)
    if (rec?.posterPath) prefetchVideoUrl(rec.posterPath)
  }
})

watch(
  [() => store.images.length, () => videoStore.videos.length],
  async () => {
    if (activeId.value == null && (store.images.length || videoStore.videos.length)) {
      await store.resetFeed()
      setActive(store.nextImage() ?? null)
      await loadTags()
    }
  },
)
</script>

<template>
  <div class="feed">
    <template v-if="activeMedia">
      <!-- 媒体舞台：按媒体类型解析图片/视频渲染器，图片保持原缩放舞台行为 -->
      <MediaStage
        :media="activeMedia"
        :active="!sheetOpen"
        :reset-key="`${activeMedia.id}-${viewSeq}`"
        :switch-direction="navDir"
        :swipe-enabled="!sheetOpen"
        :tap-delay="260"
        :chrome-visible="chromeVisible"
        @tap="onPhotoTap"
        @double-tap="onPhotoDoubleTap"
        @swipe="onPhotoSwipe"
        @zoom="onPhotoZoom"
        @progress="onVideoProgress"
      />

      <!-- 顶部：模式与进度，轻量浮层 -->
      <div class="chrome-top" :class="{ hidden: !chromeVisible }">
        <button class="mode" @click="toggleMode">
          <AppIcon name="sparkles" :size="14" />
          {{ feedModeLabel }}
        </button>
        <span class="progress">{{ position }} / {{ total }}</span>
        <i
          class="top-line"
          :style="{ width: `${total ? (position / total) * 100 : 0}%` }"
        ></i>
      </div>

      <!-- 底部渐变与左下角信息（均为悬浮层，不占用媒体展示高度） -->
      <div class="scrim" :class="{ hidden: !chromeVisible }"></div>

      <CaptionOverlay
        v-show="chromeVisible"
        :image="activeMedia"
        :tags="activeTagObjects"
        @expand="openSheet(false)"
      />

      <div v-show="chromeVisible" class="rail">
        <LikeHeart
          class="rail-btn"
          :class="{ on: activeMedia.isFavorite }"
          :active="!!activeMedia.isFavorite"
          :size="20"
          :title="activeMedia.isFavorite ? '取消喜欢' : '喜欢'"
          :aria-label="activeMedia.isFavorite ? '取消喜欢' : '喜欢'"
          @toggle="toggleFav"
        />
        <button class="rail-btn" title="标签" aria-label="标签" @click.stop="openSheet(false, 'tags')">
          <AppIcon name="tag" :size="18" />
        </button>
        <button class="rail-btn" title="编辑配文" aria-label="编辑配文" @click.stop="openSheet(true, 'caption')">
          <AppIcon name="sliders" :size="18" />
        </button>
        <button class="rail-btn" title="保存当前画面" aria-label="保存当前画面" @click.stop="saveCurrentFrame">
          <AppIcon name="download" :size="18" />
        </button>
        <button class="rail-btn" title="下一项" aria-label="下一项" @click.stop="advance">
          <AppIcon name="chevronDown" :size="20" />
        </button>
      </div>

      <Transition name="hint">
        <div v-if="hintVisible" class="hint" @click="dismissHint">
          <AppIcon name="arrowUp" :size="16" />
          单击显隐浮层 · 上滑切换 · 双击喜欢 · 长按倍速 · 左右拖动调进度
        </div>
      </Transition>

      <HeartBurst v-for="b in bursts" :key="b.id" :x="b.x" :y="b.y" />

      <PreloadImage v-for="p in preloadPaths" :key="p" :path="p" />

      <ImageDetailSheet
        v-if="sheetOpen"
        :image="activeMedia"
        :tag-ids="activeTags"
        :all-tags="store.tags"
        :start-editing="sheetEdit"
        :focus="sheetFocus"
        :reason="activeReason"
        @close="closeSheet"
        @confirm="confirmCaption"
        @set-tags="setTags"
        @toggle-fav="toggleFav"
        @update-source="updateSource"
      />
    </template>

    <div v-else-if="!store.initialized || !videoStore.initialized" class="empty">
      <span class="spinner"><AppIcon name="spinner" :size="30" /></span>
      <p class="empty-title">正在准备图库…</p>
    </div>

    <div v-else class="empty">
      <div class="empty-logo">流影 Flux</div>
      <p class="empty-title">还没有内容</p>
      <p class="empty-desc">导入本地图片或视频开始刷图，或在「发现」里逛一圈</p>
      <div class="row empty-actions">
        <button class="btn" @click="$router.push('/library')">导入图片</button>
        <button class="btn ghost" @click="$router.push('/videos')">导入视频</button>
        <button class="btn ghost" @click="$router.push('/gallery')">去发现</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.feed {
  position: relative;
  height: 100%;
  background: #000;
  overflow: hidden;
  user-select: none;
  touch-action: manipulation;
}

.chrome-top {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: calc(4px + var(--safe-top)) 12px 12px;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0.55), transparent);
  transition: opacity 0.18s ease, transform 0.18s ease;
}
.chrome-top.hidden { opacity: 0; transform: translateY(-6px); pointer-events: none; }
.mode {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 44px;
  border: 1px solid var(--glass-border);
  background: var(--glass);
  color: #fff;
  backdrop-filter: blur(16px) saturate(1.4);
  -webkit-backdrop-filter: blur(16px) saturate(1.4);
  transition: background 0.15s ease, transform 0.14s ease;
}
.mode {
  padding: 0 14px;
  border-radius: 999px;
  font-size: 12.5px;
}
.mode:active { background: var(--glass-strong); transform: scale(0.97); }
.progress {
  padding: 0 4px;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.86);
  letter-spacing: 0.3px;
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.55);
}
.top-line {
  position: absolute;
  left: 0;
  bottom: 0;
  height: 2px;
  background: linear-gradient(90deg, var(--accent), var(--accent-2));
  border-radius: 0 2px 2px 0;
  transition: width 0.25s ease;
}

.scrim {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: var(--bottom-scrim-h);
  z-index: 3;
  pointer-events: none;
  background: var(--bottom-scrim);
  transition: opacity 0.2s ease;
}
.scrim.hidden { opacity: 0; }

.rail {
  position: absolute;
  right: 10px;
  bottom: var(--content-bottom);
  z-index: 5;
  display: flex;
  flex-direction: column;
  gap: 10px;
  transition: opacity 0.18s ease, transform 0.18s ease;
}
.rail-btn {
  width: 44px;
  height: 44px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 1px solid var(--glass-border);
  border-radius: 50%;
  background: var(--glass);
  color: #fff;
  backdrop-filter: blur(16px) saturate(1.4);
  -webkit-backdrop-filter: blur(16px) saturate(1.4);
  transition: transform 0.14s ease, background 0.15s ease;
}
.rail-btn:active { transform: scale(0.92); background: var(--glass-strong); }
.rail-btn.on { color: var(--accent); }

.hint {
  position: absolute;
  left: 50%;
  top: 18%;
  z-index: 6;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 15px;
  border-radius: 999px;
  background: rgba(20, 20, 26, 0.78);
  border: 1px solid rgba(255, 255, 255, 0.14);
  color: #fff;
  font-size: 12.5px;
  white-space: nowrap;
}
.hint-enter-active, .hint-leave-active { transition: opacity 0.25s ease, transform 0.25s ease; }
.hint-enter-from, .hint-leave-to { opacity: 0; transform: translate(-50%, 6px); }

.empty {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  text-align: center;
  padding: 24px 24px calc(var(--tabbar-space) + 24px);
}
.empty-actions { flex-wrap: wrap; justify-content: center; }
.empty-logo { font-size: 32px; font-weight: 800; letter-spacing: 3px; margin-bottom: 2px; }
.empty-title { margin: 0; font-size: 15px; color: var(--text-2); }
.empty-desc { margin: 0 0 8px; font-size: 13px; color: var(--text-3); max-width: 280px; line-height: 1.6; }
.spinner { color: var(--accent); animation: spin 0.9s linear infinite; display: inline-flex; }
@keyframes spin { to { transform: rotate(360deg); } }
</style>
