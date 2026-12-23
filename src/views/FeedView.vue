<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import { useImageUrl } from '@/composables/useImageUrl'
import CaptionOverlay from '@/components/CaptionOverlay.vue'
import ImageDetailSheet from '@/components/ImageDetailSheet.vue'
import PreloadImage from '@/components/PreloadImage.vue'
import AppIcon from '@/components/AppIcon.vue'
import { useCriticalTask } from '@/composables/useCriticalTask'

const store = useAppStore()
const { show } = useToast()

const activeId = ref(null)
const activeImage = computed(
  () => store.images.find((i) => i.id === activeId.value) ?? null,
)
const activeTags = ref([])
const activeTagObjects = computed(() =>
  store.tags.filter((t) => activeTags.value.includes(t.id)),
)
const activePath = computed(() => activeImage.value?.thumbMedium ?? '')
const { url } = useImageUrl(activePath)

const total = computed(() => store.images.length)
const position = computed(() => store.feed.indexOf(activeId.value ?? -1) + 1)
const feedModeLabel = computed(() => (store.feedMode === 'personal' ? '个性推荐' : '随机刷图'))
const enteredAt = ref(Date.now())

// 图片全屏展示，文字与操作以轻量浮层贴在边缘；单击切换显隐，双击喜欢
const chromeVisible = ref(true)
const sheetOpen = ref(false)
const sheetEdit = ref(false)
const sheetFocus = ref('')
// 详情弹层打开时阻止自动刷新，避免丢失正在编辑的配文
useCriticalTask('editing', () => sheetOpen.value)
let tapTimer = 0
const bursts = ref([])
let burstSeq = 0

// 首次进入的手势引导
const HINT_KEY = 'flux.feed.hint.v2'
const hintVisible = ref(false)
let hintTimer = 0

// 预加载：下一张、下下张、上一张
const preloadPaths = computed(() => {
  if (!activeImage.value) return []
  const idx = store.feed.indexOf(activeImage.value.id)
  if (idx < 0) return []
  const ids = []
  if (store.feed[idx + 1] != null) ids.push(store.feed[idx + 1])
  if (store.feed[idx + 2] != null) ids.push(store.feed[idx + 2])
  if (idx > 0) ids.push(store.feed[idx - 1])
  return ids
    .map((id) => store.images.find((i) => i.id === id)?.thumbMedium)
    .filter(Boolean)
})

async function loadTags() {
  if (activeId.value == null) {
    activeTags.value = []
    return
  }
  activeTags.value = await store.tagsForImage(activeId.value)
}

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

async function advance() {
  dismissHint()
  closeSheet()
  if (activeId.value != null) {
    const dwell = Date.now() - enteredAt.value
    await store.recordEvent({
      imageId: activeId.value,
      type: dwell < 1000 ? 'skip' : 'view',
      dwellMs: dwell,
      createdAt: Date.now(),
    })
  }
  const next = store.nextImage()
  if (next === undefined) {
    show('已经刷完一轮，重新洗牌')
    await store.resetFeed()
    const again = store.nextImage()
    if (again === undefined) {
      show('还没有图片，去「资源」页导入吧')
      return
    }
    activeId.value = again
  } else {
    activeId.value = next
  }
  enteredAt.value = Date.now()
  chromeVisible.value = true
  await loadTags()
}

async function goBack() {
  dismissHint()
  closeSheet()
  const idx = store.feed.indexOf(activeId.value ?? -1)
  if (idx > 0) {
    activeId.value = store.feed[idx - 1]
    enteredAt.value = Date.now()
    chromeVisible.value = true
    await loadTags()
  }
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

let wheelLock = 0
async function onWheel(e) {
  if (sheetOpen.value) return
  e.preventDefault()
  const now = Date.now()
  if (now - wheelLock < 500 || Math.abs(e.deltaY) < 12) return
  wheelLock = now
  if (e.deltaY > 0) await advance()
  else await goBack()
}

let startX = 0
let startY = 0
let startTime = 0
let touchLock = 0
function onTouchStart(e) {
  const t = e.touches[0]
  startX = t.clientX
  startY = t.clientY
  startTime = Date.now()
}
async function onTouchEnd(e) {
  if (sheetOpen.value) return
  const t = e.changedTouches[0]
  const dx = t.clientX - startX
  const dy = t.clientY - startY
  const dt = Math.max(1, Date.now() - startTime)
  const now = Date.now()
  if (now - touchLock < 380) return
  // 横向位移占优：交给系统处理（含 iOS 左侧返回手势），不切图
  if (Math.abs(dx) > Math.abs(dy)) return
  const threshold = Math.min(90, Math.max(40, window.innerHeight * 0.08))
  const isFlick = Math.abs(dy) / dt > 0.45 && Math.abs(dy) > 24
  if (Math.abs(dy) < threshold && !isFlick) return
  touchLock = now
  if (dy < 0) await advance()
  else await goBack()
}

function spawnBurst(x, y) {
  const id = ++burstSeq
  bursts.value.push({ id, x, y })
  window.setTimeout(() => {
    bursts.value = bursts.value.filter((b) => b.id !== id)
  }, 780)
}

function onPhotoTap(e) {
  if (tapTimer) {
    window.clearTimeout(tapTimer)
    tapTimer = 0
    spawnBurst(e.clientX, e.clientY)
    if (activeImage.value && !activeImage.value.isFavorite) toggleFav()
    return
  }
  tapTimer = window.setTimeout(() => {
    tapTimer = 0
    chromeVisible.value = !chromeVisible.value
  }, 260)
}

async function setTags(ids) {
  if (activeId.value == null) return
  await store.setImageTags(activeId.value, ids)
  activeTags.value = ids
}

async function confirmCaption(text) {
  if (activeId.value == null) return
  await store.confirmCaption(activeId.value, text)
  show('配文已保存')
}

async function toggleFav() {
  if (activeImage.value) {
    await store.toggleFavorite(activeImage.value.id)
  }
}

async function toggleMode() {
  await store.resetFeed(store.feedMode === 'random' ? 'personal' : 'random')
  activeId.value = store.nextImage() ?? null
  closeSheet()
  enteredAt.value = Date.now()
  await loadTags()
  show(store.feedMode === 'random' ? '随机模式' : '个性模式')
}

onMounted(async () => {
  window.addEventListener('keydown', onKey)
  try {
    await store.initialize()
  } catch {
    /* 初始化错误由 App 统一提示 */
  }
  const pending = store.consumePendingFeed()
  if (pending !== null) {
    activeId.value = pending
  } else {
    await store.resetFeed('random')
    activeId.value = store.nextImage() ?? null
  }
  await loadTags()
  if (!localStorage.getItem(HINT_KEY)) {
    hintVisible.value = true
    hintTimer = window.setTimeout(dismissHint, 4200)
  }
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  window.clearTimeout(tapTimer)
  window.clearTimeout(hintTimer)
})
watch(() => store.images.length, async () => {
  if (activeId.value == null && store.images.length) {
    await store.resetFeed()
    activeId.value = store.nextImage() ?? null
    await loadTags()
  }
})
</script>

<template>
  <div
    class="feed"
    @wheel="onWheel"
    @touchstart.passive="onTouchStart"
    @touchend.passive="onTouchEnd"
  >
    <template v-if="activeImage">
      <!-- 同图虚化层铺底：图片按 contain 完整展示，两侧留白不再空洞 -->
      <img v-if="url" :src="url" class="photo-blur" alt="" aria-hidden="true" draggable="false" />
      <Transition name="photo" mode="out-in">
        <img
          v-if="url"
          :key="activeImage.id"
          :src="url"
          class="photo"
          :alt="activeImage.caption || activeImage.originalName"
          draggable="false"
        />
      </Transition>
      <div class="tap-layer" @click="onPhotoTap"></div>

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

      <!-- 底部渐变与左下角信息（均为悬浮层，不占用图片展示高度） -->
      <div class="scrim" :class="{ hidden: !chromeVisible }"></div>

      <CaptionOverlay
        v-show="chromeVisible"
        :image="activeImage"
        :tags="activeTagObjects"
        @expand="openSheet(false)"
      />

      <div v-show="chromeVisible" class="rail">
        <button
          class="rail-btn"
          :class="{ on: activeImage.isFavorite }"
          :title="activeImage.isFavorite ? '取消喜欢' : '喜欢'"
          :aria-label="activeImage.isFavorite ? '取消喜欢' : '喜欢'"
          @click.stop="toggleFav"
        >
          <AppIcon :name="activeImage.isFavorite ? 'heartFill' : 'heart'" :size="20" />
        </button>
        <button class="rail-btn" title="标签" aria-label="标签" @click.stop="openSheet(false, 'tags')">
          <AppIcon name="tag" :size="18" />
        </button>
        <button class="rail-btn" title="编辑配文" aria-label="编辑配文" @click.stop="openSheet(true, 'caption')">
          <AppIcon name="sliders" :size="18" />
        </button>
        <button class="rail-btn" title="下一张" aria-label="下一张" @click.stop="advance">
          <AppIcon name="chevronDown" :size="20" />
        </button>
      </div>

      <button
        v-if="!chromeVisible"
        class="show-info"
        @click.stop="chromeVisible = true"
      >
        <AppIcon name="chevronDown" :size="15" />
        显示信息
      </button>

      <Transition name="hint">
        <div v-if="hintVisible" class="hint" @click="dismissHint">
          <AppIcon name="arrowUp" :size="16" />
          上滑切换 · 双击喜欢
        </div>
      </Transition>

      <span
        v-for="b in bursts"
        :key="b.id"
        class="burst"
        :style="{ left: b.x + 'px', top: b.y + 'px' }"
      >
        <AppIcon name="heartFill" :size="96" />
      </span>

      <PreloadImage v-for="p in preloadPaths" :key="p" :path="p" />

      <ImageDetailSheet
        v-if="sheetOpen"
        :image="activeImage"
        :tag-ids="activeTags"
        :all-tags="store.tags"
        :start-editing="sheetEdit"
        :focus="sheetFocus"
        @close="closeSheet"
        @confirm="confirmCaption"
        @set-tags="setTags"
        @toggle-fav="toggleFav"
      />
    </template>

    <div v-else-if="!store.initialized" class="empty">
      <span class="spinner"><AppIcon name="spinner" :size="30" /></span>
      <p class="empty-title">正在准备图库…</p>
    </div>

    <div v-else class="empty">
      <div class="empty-logo">流影 Flux</div>
      <p class="empty-title">还没有图片</p>
      <p class="empty-desc">导入本地图片开始刷图，或在「发现」里逛一圈</p>
      <div class="row">
        <button class="btn" @click="$router.push('/library')">导入图片</button>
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
.photo-blur {
  position: absolute;
  inset: -24px;
  width: calc(100% + 48px);
  height: calc(100% + 48px);
  object-fit: cover;
  filter: blur(28px) brightness(0.42) saturate(1.15);
  transform: scale(1.04);
  opacity: 0.9;
  pointer-events: none;
}
.photo {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.photo-enter-active, .photo-leave-active { transition: opacity 0.16s ease; }
.photo-enter-from, .photo-leave-to { opacity: 0; }
.tap-layer { position: absolute; inset: 0; z-index: 1; }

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
  gap: 6px;
  height: 44px;
  padding: 0 14px;
  border: 1px solid var(--glass-border);
  border-radius: 999px;
  background: var(--glass);
  color: #fff;
  font-size: 12.5px;
  backdrop-filter: blur(16px) saturate(1.4);
  -webkit-backdrop-filter: blur(16px) saturate(1.4);
  transition: background 0.15s ease, transform 0.14s ease;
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

.show-info {
  position: absolute;
  left: 50%;
  bottom: var(--content-bottom);
  z-index: 6;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 44px;
  padding: 0 18px;
  border: 1px solid var(--glass-border);
  border-radius: 999px;
  background: var(--glass-strong);
  color: var(--bottom-text);
  font-size: var(--bottom-font-btn);
  white-space: nowrap;
  backdrop-filter: blur(16px) saturate(1.4);
  -webkit-backdrop-filter: blur(16px) saturate(1.4);
}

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

.burst {
  position: fixed;
  z-index: 7;
  pointer-events: none;
  color: var(--accent);
  transform: translate(-50%, -50%);
  filter: drop-shadow(0 6px 18px rgba(255, 45, 85, 0.5));
  animation: burst 0.78s cubic-bezier(0.2, 0.8, 0.2, 1) forwards;
}
@keyframes burst {
  0% { opacity: 0; transform: translate(-50%, -50%) scale(0.4); }
  30% { opacity: 1; transform: translate(-50%, -50%) scale(1.15); }
  100% { opacity: 0; transform: translate(-50%, -85%) scale(0.9); }
}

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
.empty-logo { font-size: 32px; font-weight: 800; letter-spacing: 3px; margin-bottom: 2px; }
.empty-title { margin: 0; font-size: 15px; color: var(--text-2); }
.empty-desc { margin: 0 0 8px; font-size: 13px; color: var(--text-3); max-width: 280px; line-height: 1.6; }
.spinner { color: var(--accent); animation: spin 0.9s linear infinite; display: inline-flex; }
@keyframes spin { to { transform: rotate(360deg); } }
</style>
