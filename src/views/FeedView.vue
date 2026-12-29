<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import { useImageUrl } from '@/composables/useImageUrl'
import { getFeedReason } from '@/services/recommender'
import { buildPreloadPaths, getDeviceMemory } from '@/composables/useFeedPreload'
import CaptionOverlay from '@/components/CaptionOverlay.vue'
import ImageDetailSheet from '@/components/ImageDetailSheet.vue'
import PreloadImage from '@/components/PreloadImage.vue'
import AppIcon from '@/components/AppIcon.vue'
import LikeHeart from '@/components/LikeHeart.vue'
import HeartBurst from '@/components/HeartBurst.vue'
import ZoomableImage from '@/components/ZoomableImage.vue'
import { useCriticalTask } from '@/composables/useCriticalTask'
import { useSideMenu } from '@/composables/useSideMenu'

const store = useAppStore()
const { show } = useToast()
const { openMenu } = useSideMenu()

const activeId = ref(null)
// 切图方向：驱动 300ms 切换动画（next 上滑进入，prev 下滑进入）
const navDir = ref('next')
// 每次切图递增：即使新一轮洗牌回到同一张图，也能触发缩放舞台复位
const viewSeq = ref(0)
function setActive(id) {
  activeId.value = id
  viewSeq.value++
}
const activeImage = computed(
  () => store.images.find((i) => i.id === activeId.value) ?? null,
)
const activeTags = ref([])
const activeTagObjects = computed(() =>
  store.tags.filter((t) => activeTags.value.includes(t.id)),
)
// 全屏展示直接用 OPFS 中的原图，保证与原始清晰度一致；虚化背景用中图降低解码开销
const activePath = computed(
  () => activeImage.value?.fileHandle || activeImage.value?.thumbMedium || '',
)
const blurPath = computed(
  () => activeImage.value?.thumbMedium || activeImage.value?.fileHandle || '',
)
const { url } = useImageUrl(activePath)
const { url: blurUrl } = useImageUrl(blurPath)

// 进度以当前刷图队列为准（检索跳转时队列是结果集，而非全库图片）
const total = computed(() => store.bag?.source?.length || store.images.length)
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
const bursts = ref([])
let burstSeq = 0

// 首次进入的手势引导
const HINT_KEY = 'flux.feed.hint.v3'
const hintVisible = ref(false)
let hintTimer = 0

// 预加载：按设备内存与图片像素量自适应选择原图/中图，配合 PreloadImage 队列限制并发解码
const imagesById = computed(() => new Map(store.images.map((img) => [img.id, img])))
const preloadPaths = computed(() => {
  if (!activeImage.value) return []
  const idx = store.feed.indexOf(activeImage.value.id)
  if (idx < 0) return []
  return buildPreloadPaths({
    activeIndex: idx,
    feedIds: store.feed,
    imagesById: imagesById.value,
    deviceMemory: getDeviceMemory(),
  })
})

let zoomSignal = false
function onPhotoZoom() {
  zoomSignal = true
}
const activeReason = computed(() =>
  activeId.value != null && store.feedMode === 'personal' ? getFeedReason(activeId.value) : '',
)

let tagSeq = 0
async function loadTags() {
  const my = ++tagSeq
  if (activeId.value == null) {
    activeTags.value = []
    return
  }
  const ids = await store.tagsForImage(activeId.value)
  if (my === tagSeq) activeTags.value = ids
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

const advancing = ref(false)
async function advance() {
  // 防止快速连按/连滑并发记录同一张图或跳过中间图片
  if (advancing.value) return
  advancing.value = true
  try {
    dismissHint()
    closeSheet()
    navDir.value = 'next'
    const prevId = activeId.value
    const zoomed = zoomSignal
    const dwell = Date.now() - enteredAt.value
    let next = store.nextImage()
    if (next === undefined) {
      show('已经刷完一轮，重新洗牌')
      await store.resetFeed()
      next = store.nextImage()
      if (next === undefined) {
        show('还没有图片，去「图库」页导入吧')
        return
      }
    }
    // 先切换画面，事件写入异步落盘，不阻塞切图手感
    setActive(next)
    zoomSignal = false
    enteredAt.value = Date.now()
    chromeVisible.value = true
    loadTags()
    if (prevId != null) {
      store.recordEvent({
        imageId: prevId,
        type: dwell < 1000 ? 'skip' : 'view',
        dwellMs: dwell,
        zoomed,
      }).catch(() => undefined)
    }
  } finally {
    advancing.value = false
  }
}

async function goBack() {
  if (advancing.value) return
  dismissHint()
  closeSheet()
  const idx = store.feed.indexOf(activeId.value ?? -1)
  if (idx > 0) {
    navDir.value = 'prev'
    const targetId = store.feed[idx - 1]
    setActive(targetId)
    zoomSignal = false
    enteredAt.value = Date.now()
    chromeVisible.value = true
    loadTags()
    // 回看上一张作为独立正向反馈信号
    store.recordEvent({ imageId: targetId, type: 'revisit', dwellMs: 0 }).catch(() => undefined)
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

function spawnBurst(x, y) {
  const id = ++burstSeq
  bursts.value.push({ id, x, y })
  window.setTimeout(() => {
    bursts.value = bursts.value.filter((b) => b.id !== id)
  }, 920)
}

// 单击显隐浮层；双击喜欢（带爱心爆裂动效）；1x 下上下滑动切图（缩放后由图片舞台接管为平移）
function onPhotoTap() {
  if (sheetOpen.value) return
  chromeVisible.value = !chromeVisible.value
}

function onPhotoDoubleTap({ x, y }) {
  if (sheetOpen.value) return
  spawnBurst(x, y)
  if (activeImage.value && !activeImage.value.isFavorite) toggleFav()
}

async function onPhotoSwipe(dir) {
  if (sheetOpen.value) return
  navDir.value = dir
  if (dir === 'next') await advance()
  else await goBack()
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

async function updateSource(url) {
  if (activeId.value == null) return
  try {
    await store.updateSource(activeId.value, url)
    show('来源已保存')
  } catch (e) {
    show(e instanceof Error ? e.message : '保存失败')
  }
}

async function toggleFav() {
  if (!activeImage.value) return
  try {
    await store.toggleFavorite(activeImage.value.id)
  } catch (e) {
    show(e instanceof Error ? e.message : '操作失败')
  }
}

async function toggleMode() {
  await store.resetFeed(store.feedMode === 'random' ? 'personal' : 'random')
  navDir.value = 'next'
  zoomSignal = false
  setActive(store.nextImage() ?? null)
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
    setActive(pending)
  } else {
    await store.resetFeed(store.feedMode)
    setActive(store.nextImage() ?? null)
  }
  await loadTags()
  if (!localStorage.getItem(HINT_KEY)) {
    hintVisible.value = true
    hintTimer = window.setTimeout(dismissHint, 4200)
  }
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  window.clearTimeout(hintTimer)
})
watch(() => store.images.length, async () => {
  if (activeId.value == null && store.images.length) {
    await store.resetFeed()
    setActive(store.nextImage() ?? null)
    await loadTags()
  }
})
</script>

<template>
  <div class="feed">
    <!-- 空图库 / 加载中也要保留二级菜单入口（有图时使用顶部浮层内的菜单按钮） -->
    <button
      v-if="!activeImage"
      class="menu-btn empty-menu-btn"
      type="button"
      aria-label="打开菜单"
      @click.stop="openMenu"
    >
      <AppIcon name="menu" :size="19" />
    </button>

    <template v-if="activeImage">
      <!-- 同图虚化层铺底：图片按 contain 完整展示，两侧留白不再空洞 -->
      <img v-if="blurUrl" :src="blurUrl" class="photo-blur" alt="" aria-hidden="true" draggable="false" />
      <!-- 原图直出 + 缩放舞台：双指捏合 / 滚轮缩放 0.5x-10x、拖拽平移、边界回弹 -->
      <ZoomableImage
        v-if="url"
        :src="url"
        :alt="activeImage.caption || activeImage.originalName"
        :aspect="activeImage.width && activeImage.height ? activeImage.width / activeImage.height : 0"
        :reset-key="`${activeImage.id}-${viewSeq}`"
        :switch-direction="navDir"
        swipe-enabled
        double-tap-action="like"
        :tap-delay="260"
        @tap="onPhotoTap"
        @double-tap="onPhotoDoubleTap"
        @swipe="onPhotoSwipe"
        @zoom="onPhotoZoom"
      />

      <!-- 顶部：二级菜单、模式与进度，轻量浮层 -->
      <div class="chrome-top" :class="{ hidden: !chromeVisible }">
        <button class="menu-btn" type="button" aria-label="打开菜单" @click.stop="openMenu">
          <AppIcon name="menu" :size="19" />
        </button>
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
        <LikeHeart
          class="rail-btn"
          :class="{ on: activeImage.isFavorite }"
          :active="!!activeImage.isFavorite"
          :size="20"
          :title="activeImage.isFavorite ? '取消喜欢' : '喜欢'"
          :aria-label="activeImage.isFavorite ? '取消喜欢' : '喜欢'"
          @toggle="toggleFav"
        />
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

      <Transition name="hint">
        <div v-if="hintVisible" class="hint" @click="dismissHint">
          <AppIcon name="arrowUp" :size="16" />
          上滑切换 · 双击喜欢 · 双指/滚轮缩放
        </div>
      </Transition>

      <HeartBurst v-for="b in bursts" :key="b.id" :x="b.x" :y="b.y" />

      <PreloadImage v-for="p in preloadPaths" :key="p" :path="p" />

      <ImageDetailSheet
        v-if="sheetOpen"
        :image="activeImage"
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
.menu-btn,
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
.menu-btn {
  flex: none;
  width: 44px;
  padding: 0;
  border-radius: 50%;
}
.mode {
  padding: 0 14px;
  border-radius: 999px;
  font-size: 12.5px;
}
.menu-btn:active,
.mode:active { background: var(--glass-strong); transform: scale(0.97); }
.empty-menu-btn {
  position: absolute;
  top: calc(10px + var(--safe-top));
  left: 12px;
  z-index: 10;
}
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
.empty-logo { font-size: 32px; font-weight: 800; letter-spacing: 3px; margin-bottom: 2px; }
.empty-title { margin: 0; font-size: 15px; color: var(--text-2); }
.empty-desc { margin: 0 0 8px; font-size: 13px; color: var(--text-3); max-width: 280px; line-height: 1.6; }
.spinner { color: var(--accent); animation: spin 0.9s linear infinite; display: inline-flex; }
@keyframes spin { to { transform: rotate(360deg); } }
</style>
