<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import { usePageBack } from '@/composables/usePageBack'
import { useVerticalSwipe } from '@/composables/useVerticalSwipe'
import AppIcon from '@/components/AppIcon.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import HeartBurst from '@/components/HeartBurst.vue'
import ImageDetailSheet from '@/components/ImageDetailSheet.vue'
import LikeHeart from '@/components/LikeHeart.vue'
import VideoCompressSheet from '../components/VideoCompressSheet.vue'
import VideoIcon from '../components/VideoIcon.vue'
import VideoPlayer from '../components/VideoPlayer.vue'
import { useVideoSound } from '../composables/useVideoSound'
import { prefetchVideoUrl, useVideoUrl } from '../composables/useVideoUrl'
import { formatBytes, formatDuration } from '../media/videoMedia'
import { recordMediaEvent } from '@/services/media/mediaEvents'
import { videoFeedKey } from '@/services/media/feedKeys'
import { getFeedReason } from '@/services/recommender'
import { useVideoStore } from '../stores/video'

const route = useRoute()
const router = useRouter()
const store = useVideoStore()
const appStore = useAppStore()
const { show } = useToast()
const goBack = usePageBack('/videos')

const HINT_KEY = 'flux.video.hint.v1'
const ready = ref(false)
// 默认展示模式：进入即全屏播放，编辑/控件浮层隐藏，单击画面才显隐
const chromeVisible = ref(false)
const showHint = ref(false)
const confirmTrash = ref(false)
const confirmPurge = ref(false)
const sheetOpen = ref(false)
const sheetEdit = ref(false)
const sheetFocus = ref('')
const compressOpen = ref(false)
const activeTags = ref([])
const bursts = ref([])
let burstSeq = 0
let hintTimer = 0
let tagSeq = 0

const videoId = computed(() => Number(route.params.id))
const current = computed(() => store.records.find((v) => v.id === videoId.value) || null)
const isTrash = computed(() => !!current.value?.isDeleted)
const scopeFavorite = computed(() => route.query.scope === 'favorite')
// 详情页上下滑切换队列：非删除视频（来源为收藏筛选时仅收藏），与列表页排序一致
const playlist = computed(() =>
  scopeFavorite.value ? store.videos.filter((v) => v.isFavorite) : store.videos,
)
const position = computed(() => playlist.value.findIndex((v) => v.id === videoId.value) + 1)
const total = computed(() => playlist.value.length)

const currentPath = computed(() =>
  current.value && !current.value.isDeleted ? current.value.fileHandle || '' : '',
)
const posterPath = computed(() => current.value?.posterPath || '')
const { url: videoUrl } = useVideoUrl(currentPath)
const { url: posterUrl } = useVideoUrl(posterPath)
const { muted, setMuted } = useVideoSound()

const title = computed(
  () => current.value?.caption || current.value?.captionCandidate || current.value?.originalName || '视频',
)
const metaLine = computed(() => {
  const v = current.value
  if (!v) return ''
  const parts = []
  if (v.durationMs) parts.push(formatDuration(v.durationMs))
  if (v.width && v.height) parts.push(`${v.width}×${v.height}`)
  if (v.size) parts.push(formatBytes(v.size))
  if (v.mime) parts.push(String(v.mime).replace(/^video\//, '').toUpperCase())
  return parts.join(' · ')
})
const mediaForSheet = computed(() =>
  current.value ? { ...current.value, mediaType: 'video', mediaId: current.value.id } : null,
)
const reason = computed(() => (current.value ? getFeedReason(videoFeedKey(current.value.id)) : ''))
const isOverlayOpen = computed(
  () =>
    sheetOpen.value ||
    compressOpen.value ||
    confirmTrash.value ||
    confirmPurge.value ||
    isTrash.value,
)

// ---------- 播放反馈：进入/切换/离开时记录观看时长、完播与快速划走 ----------
function emptyStats() {
  return { currentTime: 0, duration: 0, watchedMs: 0, progress: 0, completed: false }
}
let session = { record: null, stats: emptyStats(), saved: true }

function onPlayerProgress(payload) {
  if (!session.record || !current.value || session.record.id !== current.value.id) return
  session.stats = { ...emptyStats(), ...payload }
}

function flushSession() {
  if (!session.record || session.saved) return
  const st = session.stats
  session.saved = true
  // 未实际播放（例如刚打开即退出）不写入浏览反馈
  if (!st || (st.watchedMs <= 0 && st.progress <= 0 && !st.completed)) return
  const playMs = Math.max(0, Math.round(st.watchedMs || 0))
  const durationMs = Math.round((st.duration || 0) * 1000) || session.record.durationMs || 0
  const progress = Number(Math.min(1, Math.max(0, st.progress || 0)).toFixed(3))
  const completed = !!st.completed || progress >= 0.9
  recordMediaEvent({
    imageId: videoFeedKey(session.record.id),
    mediaType: 'video',
    type: playMs < 1000 && !completed ? 'skip' : 'view',
    dwellMs: playMs,
    playMs,
    durationMs,
    progress,
    completed: completed ? 1 : 0,
  }).catch(() => undefined)
}

function beginSession(record) {
  flushSession()
  const active = record && !record.isDeleted
  session = {
    record: active ? { id: record.id, durationMs: record.durationMs || 0 } : null,
    stats: emptyStats(),
    saved: !active,
  }
}

async function loadVideoTags() {
  const my = ++tagSeq
  if (!current.value) {
    activeTags.value = []
    return
  }
  try {
    const ids = await store.tagsForVideo(current.value.id)
    if (my === tagSeq) activeTags.value = ids
  } catch {
    if (my === tagSeq) activeTags.value = []
  }
}

function dismissHint() {
  if (!showHint.value) return
  showHint.value = false
  window.clearTimeout(hintTimer)
  try {
    localStorage.setItem(HINT_KEY, '1')
  } catch {
    /* 忽略隐私模式下的存储失败 */
  }
}

function maybeShowHint() {
  try {
    if (localStorage.getItem(HINT_KEY)) return
  } catch {
    /* 忽略读取失败 */
  }
  showHint.value = true
  hintTimer = window.setTimeout(dismissHint, 4200)
}

function spawnBurst(x, y) {
  const id = ++burstSeq
  bursts.value.push({ id, x, y })
  window.setTimeout(() => {
    bursts.value = bursts.value.filter((b) => b.id !== id)
  }, 920)
}

// 单击暂停时露出轻量浮层，再次单击继续播放即隐藏，保持视频画面为主
function onPlayerTap({ paused } = {}) {
  chromeVisible.value = paused == null ? !chromeVisible.value : !!paused
}

function onPlayerDoubleTap({ x, y }) {
  spawnBurst(x, y)
  if (current.value && !current.value.isFavorite) toggleFavorite()
}

async function toggleFavorite() {
  if (!current.value) return
  try {
    await store.toggleFavorite(current.value.id)
  } catch (e) {
    show(e instanceof Error ? e.message : '操作失败')
  }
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

async function confirmCaption(text) {
  if (!current.value) return
  await store.saveCaption(current.value.id, text)
  show('配文已保存')
}

async function setTags(ids) {
  if (!current.value) return
  await store.setVideoTags(current.value.id, ids)
  activeTags.value = ids
}

async function updateSource(url) {
  if (!current.value) return
  try {
    await store.saveSource(current.value.id, url)
    show('来源已保存')
  } catch (e) {
    show(e instanceof Error ? e.message : '保存失败')
  }
}

function navigateTo(video) {
  chromeVisible.value = false
  confirmTrash.value = false
  confirmPurge.value = false
  sheetOpen.value = false
  router.replace({ name: 'video-detail', params: { id: video.id }, query: route.query })
}

function goRelative(step) {
  if (!current.value || current.value.isDeleted) return
  const list = playlist.value
  const idx = list.findIndex((v) => v.id === current.value.id)
  const target = list[idx + step]
  if (!target) {
    show(step > 0 ? '已经是最后一个视频' : '已经是第一个视频')
    return
  }
  dismissHint()
  navigateTo(target)
}

// 与播放器内部点击/左右拖动检测互斥：垂直滑动超过阈值才切换视频，控制条/按钮区域不参与
const swipe = useVerticalSwipe({
  threshold: 40,
  isEnabled: () => !confirmTrash.value && !confirmPurge.value && !sheetOpen.value && !compressOpen.value,
})

function onPointerDown(e) {
  dismissHint()
  if (isTrash.value || !current.value) return
  if (e.pointerType === 'mouse' && e.button !== 0) return
  if (e.target?.closest?.('.vp-controls, button, input, a')) return
  // 阻止浏览器接管纵向手势，避免移动端触发 pointercancel 导致上下滑切换失效
  if (e.cancelable) e.preventDefault()
  swipe.start(e)
}

function onPointerUp(e) {
  const res = swipe.end(e)
  if (res?.type === 'swipe') {
    if (res.dir === 'next') goRelative(1)
    else goRelative(-1)
  }
}

function onPointerCancel() {
  swipe.cancel()
}

async function moveToTrash() {
  if (!current.value) return
  flushSession()
  try {
    await store.softDelete(current.value.id)
    confirmTrash.value = false
    show('已移入回收站')
    router.replace({ name: 'videos' })
  } catch (e) {
    show(e instanceof Error ? e.message : '操作失败')
  }
}

async function restoreVideo() {
  if (!current.value) return
  try {
    await store.restore(current.value.id)
    show('已恢复')
  } catch (e) {
    show(e instanceof Error ? e.message : '恢复失败')
  }
}

async function purgeVideo() {
  if (!current.value) return
  flushSession()
  try {
    await store.purge(current.value.id)
    confirmPurge.value = false
    show('已彻底删除')
    router.replace({ name: 'videos' })
  } catch (e) {
    show(e instanceof Error ? e.message : '删除失败')
  }
}

function onKey(e) {
  if (e.key === 'Escape') {
    if (sheetOpen.value) closeSheet()
    else if (compressOpen.value) compressOpen.value = false
    else if (confirmTrash.value) confirmTrash.value = false
    else if (confirmPurge.value) confirmPurge.value = false
    else goBack()
    return
  }
  const tag = e.target?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target?.isContentEditable) return
  if (confirmTrash.value || confirmPurge.value || sheetOpen.value || compressOpen.value) return
  if (e.key === 'ArrowDown' || e.key === 'PageDown') goRelative(1)
  if (e.key === 'ArrowUp' || e.key === 'PageUp') goRelative(-1)
}

// 关闭编辑/压缩/确认弹层后播放器恢复播放，同步收起浮层保持沉浸
watch(isOverlayOpen, (open) => {
  if (!open && current.value && !current.value.isDeleted) chromeVisible.value = false
})

watch(
  [() => current.value?.id, () => current.value?.isDeleted],
  ([id, deleted]) => {
    if (id == null) return
    if (!deleted) beginSession(current.value)
    else beginSession(null)
    loadVideoTags()
  },
)
// 预热播放列表中的前后视频与封面，上下滑切换时减少等待与黑屏
watch([() => current.value?.id, () => playlist.value.length], () => {
  const list = playlist.value
  const idx = list.findIndex((v) => v.id === current.value?.id)
  for (const item of [list[idx + 1], list[idx - 1]]) {
    if (item?.fileHandle) prefetchVideoUrl(item.fileHandle)
    if (item?.posterPath) prefetchVideoUrl(item.posterPath)
  }
})
// 压缩替换原文件后重置本次播放统计，避免把旧文件观看时长带入新文件
watch(
  () => current.value?.fileHandle,
  (val, old) => {
    if (!val || !old || val === old) return
    if (session.record && current.value && session.record.id === current.value.id) {
      session.stats = emptyStats()
    }
  },
)

onMounted(async () => {
  window.addEventListener('keydown', onKey)
  try {
    await store.initialize()
  } catch (e) {
    show(e instanceof Error ? `视频库加载失败：${e.message}` : '视频库加载失败')
  }
  try {
    await appStore.initialize()
  } catch {
    /* 标签初始化失败不影响播放 */
  }
  ready.value = true
  if (current.value && !current.value.isDeleted) {
    beginSession(current.value)
    loadVideoTags()
    maybeShowHint()
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  window.clearTimeout(hintTimer)
  swipe.cancel()
  flushSession()
})
</script>

<template>
  <div
    class="video-detail"
    @pointerdown="onPointerDown"
    @pointerup="onPointerUp"
    @pointercancel="onPointerCancel"
  >
    <!-- 正常播放详情 -->
    <template v-if="current && !isTrash">
      <VideoPlayer
        :key="current.id"
        class="vd-player"
        :src="videoUrl"
        :poster="posterUrl"
        :active="!isOverlayOpen"
        loop
        autoplay
        :muted="muted"
        drag-seek
        tap-to-pause
        controlled
        :visible="chromeVisible"
        @update:muted="setMuted"
        @tap="onPlayerTap"
        @double-tap="onPlayerDoubleTap"
        @progress="onPlayerProgress"
      />

      <div class="vd-top" :class="{ hidden: !chromeVisible }">
        <button class="vd-btn" type="button" aria-label="返回视频列表" @click="goBack">
          <AppIcon name="arrowLeft" :size="19" />
        </button>
        <div class="vd-progress">{{ position }} / {{ total }}</div>
        <button
          class="vd-btn"
          type="button"
          aria-label="下一个视频"
          :disabled="position >= total"
          @click="goRelative(1)"
        >
          <AppIcon name="chevronDown" :size="20" />
        </button>
      </div>

      <div class="vd-rail" :class="{ hidden: !chromeVisible }">
        <LikeHeart
          class="vd-rail-btn"
          :class="{ on: !!current.isFavorite }"
          :active="!!current.isFavorite"
          :size="22"
          :title="current.isFavorite ? '取消喜欢' : '喜欢'"
          :aria-label="current.isFavorite ? '取消喜欢' : '喜欢'"
          @toggle="toggleFavorite"
        />
        <button
          class="vd-rail-btn"
          type="button"
          title="配文与标签"
          aria-label="配文与标签"
          @click="openSheet(false, 'tags')"
        >
          <AppIcon name="tag" :size="19" />
        </button>
        <button
          class="vd-rail-btn"
          type="button"
          title="压缩视频"
          aria-label="压缩视频"
          @click="compressOpen = true"
        >
          <VideoIcon name="compress" :size="19" />
        </button>
        <button
          class="vd-rail-btn"
          type="button"
          title="移入回收站"
          aria-label="移入回收站"
          @click="confirmTrash = true"
        >
          <AppIcon name="trash" :size="19" />
        </button>
      </div>

      <div class="vd-info" :class="{ hidden: !chromeVisible }">
        <h2 class="vd-title">{{ title }}</h2>
        <p class="vd-meta">{{ metaLine }}</p>
      </div>

      <HeartBurst v-for="b in bursts" :key="b.id" :x="b.x" :y="b.y" />

      <Transition name="hint">
        <div v-if="showHint" class="vd-hint" @click="dismissHint">
          <AppIcon name="arrowUp" :size="16" />
          单击显隐控件 · 上滑下一段 · 双击喜欢 · 长按倍速 · 左右拖动调进度
        </div>
      </Transition>

      <ImageDetailSheet
        v-if="sheetOpen && mediaForSheet"
        :image="mediaForSheet"
        :tag-ids="activeTags"
        :all-tags="appStore.tags"
        :start-editing="sheetEdit"
        :focus="sheetFocus"
        :reason="reason"
        @close="closeSheet"
        @confirm="confirmCaption"
        @set-tags="setTags"
        @toggle-fav="toggleFavorite"
        @update-source="updateSource"
      />

      <VideoCompressSheet :open="compressOpen" :video="current" @close="compressOpen = false" />
    </template>

    <!-- 回收站视频详情：恢复 / 彻底删除 -->
    <template v-else-if="current && isTrash">
      <div class="vd-trash">
        <div class="vd-trash-top">
          <button class="vd-btn" type="button" aria-label="返回视频列表" @click="goBack">
            <AppIcon name="arrowLeft" :size="19" />
          </button>
          <span>回收站中的视频</span>
        </div>
        <div class="vd-trash-cover">
          <img v-if="posterUrl" :src="posterUrl" :alt="title" draggable="false" />
          <div v-else class="vd-trash-ph"><VideoIcon name="videoPlus" :size="30" /></div>
        </div>
        <h2 class="vd-title">{{ title }}</h2>
        <p class="vd-meta">{{ metaLine }}</p>
        <div class="vd-trash-actions">
          <button class="btn block" type="button" @click="restoreVideo">
            <AppIcon name="refresh" :size="16" />
            恢复视频
          </button>
          <button class="btn danger block" type="button" @click="confirmPurge = true">
            <AppIcon name="trash" :size="16" />
            彻底删除（不可恢复）
          </button>
        </div>
      </div>
    </template>

    <!-- 记录不存在 -->
    <div v-else-if="ready" class="vd-missing">
      <div class="vd-missing-head">
        <button class="vd-btn" type="button" aria-label="返回视频列表" @click="goBack">
          <AppIcon name="arrowLeft" :size="19" />
        </button>
      </div>
      <div class="empty-state">
        <span class="es-icon"><VideoIcon name="videoPlus" :size="26" /></span>
        <h3>视频不存在</h3>
        <p>可能已被彻底删除，或链接已失效。</p>
        <button class="btn ghost" type="button" @click="router.replace('/videos')">返回视频列表</button>
      </div>
    </div>

    <div v-else class="vd-loading">
      <VideoIcon name="spinner" :size="30" class="vd-spin" />
    </div>

    <ConfirmDialog
      :open="confirmTrash"
      title="移入回收站"
      message="确定将该视频移入回收站？可在回收站中恢复。"
      cancel-text="取消"
      confirm-text="移入回收站"
      @cancel="confirmTrash = false"
      @confirm="moveToTrash"
    />
    <ConfirmDialog
      :open="confirmPurge"
      title="彻底删除视频"
      message="彻底删除后不可恢复（含原视频文件、封面与标签/行为关联）。"
      cancel-text="取消"
      confirm-text="确定彻底删除"
      danger
      @cancel="confirmPurge = false"
      @confirm="purgeVideo"
    />
  </div>
</template>

<style scoped>
.video-detail {
  position: relative;
  height: 100%;
  background: #000;
  overflow: hidden;
  user-select: none;
  /* 视频详情自行处理纵向切视频/横向调进度/点击，禁止浏览器手势抢占 */
  touch-action: none;
}
.vd-player {
  position: absolute;
  inset: 0;
}
.vd-top {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 6;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: calc(8px + var(--safe-top)) 12px 14px;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0.68), rgba(0, 0, 0, 0.16) 65%, transparent);
  transition: opacity 0.2s ease, transform 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}
.vd-top.hidden { opacity: 0; transform: translateY(-6px); pointer-events: none; }
.vd-btn {
  flex: none;
  width: 44px;
  height: 44px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 1px solid var(--glass-border);
  border-radius: 50%;
  background: var(--glass);
  color: #fff;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 4px 14px rgba(0, 0, 0, 0.24);
  backdrop-filter: blur(16px) saturate(1.4);
  -webkit-backdrop-filter: blur(16px) saturate(1.4);
  transition: background 0.15s ease, transform 0.14s ease;
}
.vd-btn:active { background: var(--glass-strong); transform: scale(0.96); }
.vd-btn:disabled { opacity: 0.35; }
.vd-progress {
  padding: 4px 11px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.45);
  border: 1px solid rgba(255, 255, 255, 0.14);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  color: rgba(255, 255, 255, 0.92);
  font-size: 12px;
  letter-spacing: 0.3px;
  font-variant-numeric: tabular-nums;
}
.vd-rail {
  position: absolute;
  right: 10px;
  bottom: calc(108px + var(--safe-bottom));
  z-index: 6;
  display: flex;
  flex-direction: column;
  gap: 10px;
  transition: opacity 0.18s ease, transform 0.18s ease;
}
.vd-rail.hidden { opacity: 0; pointer-events: none; }
.vd-rail-btn {
  width: 44px;
  height: 44px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 1px solid var(--glass-border);
  border-radius: 50%;
  background: var(--glass);
  color: #fff;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 4px 14px rgba(0, 0, 0, 0.24);
  backdrop-filter: blur(16px) saturate(1.4);
  -webkit-backdrop-filter: blur(16px) saturate(1.4);
  transition: transform 0.14s ease, background 0.15s ease;
}
.vd-rail-btn:active { transform: scale(0.92); background: var(--glass-strong); }
.vd-rail-btn.on { color: var(--accent); }
.vd-info {
  position: absolute;
  left: 12px;
  right: 68px;
  bottom: calc(108px + var(--safe-bottom));
  z-index: 5;
  pointer-events: none;
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.7);
  transition: opacity 0.18s ease;
}
.vd-info.hidden { opacity: 0; }
.vd-title {
  margin: 0 0 4px;
  font-size: 15px;
  font-weight: 650;
  line-height: 1.4;
  color: #fff;
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.vd-meta {
  margin: 0;
  font-size: 11.5px;
  color: rgba(255, 255, 255, 0.78);
}

.vd-hint {
  position: absolute;
  left: 50%;
  top: 18%;
  z-index: 7;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 15px;
  border-radius: 999px;
  background: rgba(20, 20, 26, 0.78);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3), inset 0 1px 0 rgba(255, 255, 255, 0.08);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  color: #fff;
  font-size: 12.5px;
  white-space: nowrap;
}
.hint-enter-active, .hint-leave-active { transition: opacity 0.25s ease, transform 0.25s ease; }
.hint-enter-from, .hint-leave-to { opacity: 0; transform: translate(-50%, 6px); }

.vd-trash {
  height: 100%;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: calc(12px + var(--safe-top)) 16px calc(24px + var(--safe-bottom));
  background: var(--bg-page);
}
.vd-trash-top {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 14px;
  color: var(--text-2);
}
.vd-trash-top .vd-btn { background: var(--surface-2); border-color: var(--line); color: var(--text); }
.vd-trash-cover {
  width: 100%;
  max-width: 440px;
  aspect-ratio: 16 / 10;
  margin-top: 6px;
  border-radius: 16px;
  overflow: hidden;
  background: var(--surface-2);
  border: 1px solid var(--line);
  display: grid;
  place-items: center;
}
.vd-trash-cover img { width: 100%; height: 100%; object-fit: contain; background: #000; display: block; }
.vd-trash-ph { color: var(--text-3); }
.vd-trash .vd-title {
  margin-top: 8px;
  color: var(--text);
  text-shadow: none;
  text-align: center;
  max-width: 440px;
}
.vd-trash .vd-meta { color: var(--text-3); text-shadow: none; text-align: center; }
.vd-trash-actions {
  width: 100%;
  max-width: 440px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
}

.vd-missing { height: 100%; background: var(--bg-page); }
.vd-missing-head { padding: calc(10px + var(--safe-top)) 12px 0; }
.vd-missing-head .vd-btn { background: var(--surface-2); border-color: var(--line); color: var(--text); }
.vd-loading {
  height: 100%;
  display: grid;
  place-items: center;
  color: var(--accent);
}
.vd-spin { animation: vd-spin 0.9s linear infinite; }
@keyframes vd-spin { to { transform: rotate(360deg); } }
</style>
