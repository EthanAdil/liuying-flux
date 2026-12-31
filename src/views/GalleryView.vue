<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useToast } from '@/composables/useToast'
import { useDialogFocus } from '@/composables/useDialogFocus'
import { BASE_URL } from '@/config'
import { GALLERY_STALE_DAYS, formatGalleryDate, getGalleryFreshness } from '@/services/galleryFreshness'
import { imageExtensionOfMime } from '@/services/media/image'
import { downloadImageBlob, fileStem } from '@/services/media/snapshot'
import AppIcon from '@/components/AppIcon.vue'
import ZoomableImage from '@/components/ZoomableImage.vue'

const { show } = useToast()
const data = ref({ photos: [], fetchedAt: '', source: '' })
const freshness = computed(() => getGalleryFreshness(data.value.fetchedAt))
const snapshotDateLabel = computed(() =>
  data.value.fetchedAt ? `更新于 ${formatGalleryDate(data.value.fetchedAt)}` : '数据日期未知',
)
const snapshotShortDate = computed(() => {
  const d = new Date(data.value.fetchedAt)
  return Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}/${d.getDate()}`
})
const snapshotTooltip = computed(
  () =>
    `内容为来自来源站的定期静态快照（${snapshotDateLabel.value}），非实时图库；元数据按日低频抓取，抓取失败时沿用上次数据。点击查看完整说明`,
)
const loading = ref(true)
const refreshing = ref(false)
const loadError = ref('')
const pullDistance = ref(0)
const pullReady = ref(false)
let pullStart = null
let loadActive = false
const selectedTag = ref('')
const query = ref('')
const showFilter = ref(false)
const lightbox = ref(null)
const filterRef = ref(null)
const lightboxRef = ref(null)
useDialogFocus(filterRef, {
  active: () => showFilter.value,
  onClose: () => {
    showFilter.value = false
  },
})
useDialogFocus(lightboxRef, {
  active: () => !!lightbox.value,
  onClose: () => {
    lightbox.value = null
  },
})

const VIEW_KEY = 'flux.gallery.view'
// 默认沉浸式全屏展示；仅当用户显式切到瀑布流后记住网格偏好
const view = ref(localStorage.getItem(VIEW_KEY) === 'grid' ? 'grid' : 'full')
function setView(v) {
  view.value = v
  // 进入全屏默认沉浸式隐藏浮层；单击画面才显隐
  chromeVisible.value = v !== 'full'
  localStorage.setItem(VIEW_KEY, v)
  // 首次从瀑布流切到全屏时，游标仍为 -1，需推进到第一张
  if (v === 'full' && cursor.value < 0 && queue.value.length) advance()
}

// ---------- 全屏单图队列 ----------
const queue = ref([])
const cursor = ref(-1)
const current = computed(() => data.value.photos.find((p) => p.id === queue.value[cursor.value]) ?? null)
const position = computed(() => cursor.value + 1)
const total = computed(() => queue.value.length)
// 全屏默认沉浸式隐藏浮层，上下滑动切图保持隐藏，仅单击画面显隐
const chromeVisible = ref(false)
// 切图方向：驱动 300ms 切换动画
const navDir = ref('next')

// ---------- 缩略图预览条：当前位置前后各 10 张 ----------
const THUMB_SPAN = 10
const thumbStrip = ref(null)
const photoMap = computed(() => new Map(data.value.photos.map((p) => [p.id, p])))
const thumbs = computed(() => {
  if (cursor.value < 0) return []
  const start = Math.max(0, cursor.value - THUMB_SPAN)
  const end = Math.min(queue.value.length, cursor.value + THUMB_SPAN + 1)
  const out = []
  for (let i = start; i < end; i++) {
    const photo = photoMap.value.get(queue.value[i])
    if (photo) out.push({ index: i, photo })
  }
  return out
})

function jumpTo(index) {
  if (index === cursor.value) return
  navDir.value = index > cursor.value ? 'next' : 'prev'
  cursor.value = index
}

// 把当前缩略图滚动到预览条中央（浮层隐藏时跳过，显隐切换后补正）
async function centerThumb() {
  await nextTick()
  const strip = thumbStrip.value
  const el = strip?.querySelector('.thumb.on')
  if (!strip || !el || !strip.clientWidth) return
  strip.scrollTo({ left: el.offsetLeft - strip.clientWidth / 2 + el.clientWidth / 2, behavior: 'smooth' })
}
watch(cursor, () => {
  infoExpanded.value = false
  centerThumb()
})

// 配文/标签面板：默认单行，展开只增加面板自身高度
const infoExpanded = ref(false)
const canExpandInfo = computed(() => {
  const c = current.value
  if (!c) return false
  return (c.caption || '').length > 24 || (c.tags || []).length > 0
})

// ---------- 瀑布流无限滚动 ----------
const PAGE = 20
const cycle = ref(0) // 当前是第几轮洗牌（用于循环加载）
const stream = ref([]) // { ...photo, _key } 带唯一键，允许跨轮重复
const visibleCount = ref(0)
const gridItems = computed(() => stream.value.slice(0, visibleCount.value))
const gridScroll = ref(null)

function shuffle(arr) {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

function makeCycle() {
  const c = cycle.value
  return shuffle(filtered.value).map((p) => ({ ...p, _key: `${c}-${p.id}` }))
}

function resetAll() {
  cycle.value = 0
  queue.value = shuffle(filtered.value.map((p) => p.id))
  cursor.value = -1
  stream.value = makeCycle()
  visibleCount.value = Math.min(PAGE, stream.value.length)
}

function loadMore() {
  if (!stream.value.length) return
  visibleCount.value = Math.min(stream.value.length, visibleCount.value + PAGE)
  // 接近本轮末尾时，追加新一轮洗牌，实现「不停刷新」的无限滚动
  if (stream.value.length - visibleCount.value < PAGE) {
    cycle.value++
    stream.value = stream.value.concat(makeCycle())
  }
}

function refill() {
  if (!queue.value.length) {
    show('没有匹配的图片')
    return
  }
  if (cursor.value >= queue.value.length - 1) {
    queue.value = shuffle(queue.value)
    cursor.value = -1
    show('已换一批')
  }
  cursor.value++
}

function advance() {
  if (!queue.value.length) {
    show('没有匹配的图片')
    return
  }
  navDir.value = 'next'
  if (cursor.value >= queue.value.length - 1) {
    refill()
    return
  }
  cursor.value++
}

function goBack() {
  if (!queue.value.length) return
  if (cursor.value <= 0) {
    show('已经是第一张')
    return
  }
  navDir.value = 'prev'
  cursor.value--
}

function onGridScroll(e) {
  const el = e.target
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 240) loadMore()
}

const tags = computed(() => {
  const set = new Set()
  data.value.photos.forEach((p) => (p.tags || []).forEach((t) => set.add(t)))
  return Array.from(set)
})

const filtered = computed(() =>
  data.value.photos.filter((p) => {
    const tagOk = !selectedTag.value || (p.tags || []).includes(selectedTag.value)
    const q = query.value.trim()
    const qOk =
      !q ||
      (p.caption || '').includes(q) ||
      (p.author || '').includes(q) ||
      (p.tags || []).some((t) => t.includes(q))
    return tagOk && qOk
  }),
)

async function load({ manual = false } = {}) {
  if (loadActive) return
  loadActive = true
  loading.value = true
  if (manual) {
    refreshing.value = true
    loadError.value = ''
  }
  try {
    // 时间戳 + no-store，避免 GitHub Pages/CDN 缓存导致刷新仍拿到旧的空数据
    const res = await fetch(`${BASE_URL}gallery.json?t=${Date.now()}`, { cache: 'no-store' })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const json = await res.json()
    if (!Array.isArray(json?.photos)) throw new Error('图库数据格式错误')
    data.value = json
    loadError.value = ''
    resetAll()
    if (view.value === 'full') advance()
    if (manual) show(data.value.photos?.length ? `已刷新，共 ${data.value.photos.length} 张` : '已刷新，暂无图片数据')
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : '未知错误'
    show('图库数据加载失败：' + loadError.value)
  } finally {
    loadActive = false
    loading.value = false
    refreshing.value = false
    pullDistance.value = 0
    pullReady.value = false
    pullStart = null
  }
}

// ---------- 下拉刷新：瀑布流顶部或无数据态可触发，全屏有图时不干扰上下切图 ----------
const PULL_THRESHOLD = 56
function canPull() {
  if (loading.value || showFilter.value || lightbox.value || originalViewer.value) return false
  if (!data.value.photos.length) return true
  return view.value === 'grid' && (gridScroll.value?.scrollTop ?? 0) <= 0
}
function onPullStart(e) {
  const t = e.touches?.[0]
  if (!t || !canPull()) return
  pullStart = { x: t.clientX, y: t.clientY, active: false }
}
function onPullMove(e) {
  const t = e.touches?.[0]
  const s = pullStart
  if (!t || !s) return
  const dx = t.clientX - s.x
  const dy = t.clientY - s.y
  if (dy <= 0 || Math.abs(dx) > dy) {
    s.active = false
    pullDistance.value = 0
    pullReady.value = false
    return
  }
  if (!s.active) {
    if (view.value === 'grid' && data.value.photos.length && (gridScroll.value?.scrollTop ?? 0) > 0) return
    s.active = true
  }
  if (e.cancelable) e.preventDefault()
  pullDistance.value = Math.min(88, dy * 0.45)
  pullReady.value = pullDistance.value >= PULL_THRESHOLD
}
function onPullEnd() {
  if (!pullStart) return
  const shouldRefresh = pullStart.active && pullReady.value
  pullStart = null
  pullDistance.value = 0
  pullReady.value = false
  if (shouldRefresh) load({ manual: true })
}

function openSource(p) {
  window.open(p.sourceUrl, '_blank', 'noopener')
}

const originalViewer = ref(null)
const originalRef = ref(null)
useDialogFocus(originalRef, {
  active: () => !!originalViewer.value,
  onClose: () => {
    originalViewer.value = null
  },
})

/**
 * 查看原图并保存：来源站外链无 CORS 头，且独立 PWA 中异步弹窗易被拦截，
 * 因此改为应用内原图查看层，恢复 <img> 原生长按/右键「保存图片」能力。
 */
function openOriginalViewer(p) {
  if (!p?.imageUrl) return
  originalViewer.value = p
  show('长按图片保存到相册；桌面端可右键「图片另存为」')
}

/** 保存当前画面：受 CORS 限制时回退到原图查看层，恢复系统长按保存能力 */
async function saveCurrentFrame(p) {
  if (!p?.imageUrl) return
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
  try {
    const res = await fetch(p.imageUrl, { referrerPolicy: 'no-referrer' })
    if (!res.ok) throw new Error('来源图不可读')
    const blob = await res.blob()
    const ext = imageExtensionOfMime(blob.type) || 'png'
    downloadImageBlob(blob, `${fileStem(p.caption || p.author || 'flux-discover')}-${stamp}.${ext}`)
    show('已保存当前画面')
  } catch {
    openOriginalViewer(p)
  }
}

// 单击显隐浮层；1x 下上下滑动切图（缩放后由图片舞台接管为平移）
function onStageTap() {
  if (view.value !== 'full' || showFilter.value || lightbox.value || originalViewer.value) return
  chromeVisible.value = !chromeVisible.value
  if (chromeVisible.value) centerThumb()
}

async function onStageSwipe(dir) {
  if (view.value !== 'full' || showFilter.value || lightbox.value || originalViewer.value) return
  navDir.value = dir
  if (dir === 'next') advance()
  else goBack()
}

function onLightboxTap({ zoomed }) {
  if (!zoomed) lightbox.value = null
}

function onKey(e) {
  if (e.key === 'Escape') {
    if (originalViewer.value) originalViewer.value = null
    else if (lightbox.value) lightbox.value = null
    else showFilter.value = false
    return
  }
  if (view.value !== 'full' || showFilter.value || lightbox.value || originalViewer.value) return
  if (e.key === 'ArrowDown' || e.key === 'PageDown') advance()
  else if (e.key === 'ArrowUp' || e.key === 'PageUp') goBack()
}

watch(filtered, () => {
  resetAll()
  if (view.value === 'full') advance()
})

function onNavRefresh(e) {
  if (e.detail?.path === '/gallery') load({ manual: true })
}

onMounted(async () => {
  window.addEventListener('keydown', onKey)
  window.addEventListener('flux:nav-refresh', onNavRefresh)
  await load()
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('flux:nav-refresh', onNavRefresh)
})
</script>

<template>
  <div
    class="gallery"
    :class="{ 'full-mode': view === 'full' }"
    @touchstart.passive="onPullStart"
    @touchmove="onPullMove"
    @touchend="onPullEnd"
    @touchcancel="onPullEnd"
  >
    <!-- 下拉刷新提示：随手势滑入，松手后由 load() 接管状态 -->
    <div
      v-if="pullDistance > 0 || refreshing"
      class="pull-tip"
      :class="{ dragging: !!pullStart, ready: pullReady }"
      :style="{
        opacity: refreshing ? 1 : Math.min(1, pullDistance / 40),
        transform: `translate(-50%, ${refreshing ? 16 : pullDistance - 40}px)`,
      }"
    >
      <AppIcon name="refresh" :size="14" :class="{ spin: refreshing }" />
      <span>{{ refreshing ? '正在刷新…' : pullReady ? '松开刷新' : '下拉刷新' }}</span>
    </div>

    <!-- 无数据时的加载反馈：首屏加载与手动刷新共用 -->
    <div v-if="loading && !data.photos.length" class="loading-state">
      <span class="spinner"></span>
      <p>{{ refreshing ? '正在刷新图库…' : '正在加载图库…' }}</p>
    </div>

    <!-- 顶部工具条：悬浮在图片/瀑布流之上，不占用独立布局高度 -->
    <div class="toolbar" :class="{ hidden: view === 'full' && !chromeVisible }">
      <!-- 快照说明：仅在浮层可见（或瀑布流）时显示，嵌入工具条左端自动收缩，不遮挡右侧控件 -->
      <button
        v-if="data.photos.length && (view !== 'full' || chromeVisible)"
        class="snapshot-note"
        type="button"
        :title="snapshotTooltip"
        aria-label="发现页数据为静态快照，点击查看完整说明"
        @click.stop="showFilter = true"
      >
        <AppIcon name="clock" :size="12" />
        <span>快照 · {{ snapshotShortDate || '日期未知' }}</span>
      </button>
      <div class="tools">
        <span class="count">{{ filtered.length }} 张</span>
        <button
          v-if="freshness.stale"
          class="stale-badge"
          type="button"
          :title="`元数据超过 ${GALLERY_STALE_DAYS} 天未更新或日期未知，可能已过时；点击查看数据日期`"
          @click="showFilter = true"
        >数据可能过时</button>
        <div class="seg">
          <button :class="{ on: view === 'grid' }" @click="setView('grid')">
            <AppIcon name="grid" :size="14" />
            瀑布流
          </button>
          <button :class="{ on: view === 'full' }" @click="setView('full')">
            <AppIcon name="expand" :size="14" />
            全屏
          </button>
        </div>
        <button class="icon-btn filter-btn" :class="{ on: selectedTag || query }" aria-label="筛选" @click="showFilter = true">
          <AppIcon name="filter" :size="17" />
        </button>
      </div>
    </div>

    <!-- 瀑布流视图：通栏两列铺满，配文与标签以浮层贴在图片底部 -->
    <div v-show="view === 'grid'" ref="gridScroll" class="grid-scroll" @scroll.passive="onGridScroll">
      <div class="waterfall">
        <div
          v-for="p in gridItems"
          :key="p._key"
          class="tile"
          :style="p.width && p.height ? { aspectRatio: `${p.width} / ${p.height}` } : null"
          @click="lightbox = p"
        >
          <img
            :src="p.imageUrl"
            :alt="p.caption || p.tags.join(' ')"
            referrerpolicy="no-referrer"
            loading="lazy"
          />
          <div class="tile-cap">
            <span class="cap">{{ p.caption || '（无配文）' }}</span>
            <span class="tags"><span v-for="t in (p.tags || []).slice(0, 2)" :key="t" class="tag">#{{ t }}</span></span>
          </div>
        </div>
      </div>
      <div v-if="gridItems.length" class="loader">正在加载更多…</div>
      <div v-else-if="!loading" class="empty-inline">
        <template v-if="loadError || !data.photos.length">
          <p>{{ loadError ? '图库数据加载失败' : '暂无图库数据' }}</p>
          <button class="btn xs" type="button" @click="load({ manual: true })">
            <AppIcon name="refresh" :size="13" /> 重新加载
          </button>
        </template>
        <span v-else>没有匹配的图片</span>
      </div>
    </div>

    <!-- 全屏单图视图：图片铺满整屏，工具条/按钮/信息/缩略图全部悬浮叠加 -->
    <div v-show="view === 'full'" class="gfeed">
      <template v-if="current">
        <img
          class="blur-bg"
          :key="'bg-' + current.id"
          :src="current.imageUrl"
          referrerpolicy="no-referrer"
          aria-hidden="true"
        />
        <ZoomableImage
          :src="current.imageUrl"
          :alt="current.caption || (current.tags || []).join(' ')"
          :aspect="current.width && current.height ? current.width / current.height : 0"
          :reset-key="`${cursor}-${current.id}`"
          :switch-direction="navDir"
          swipe-enabled
          double-tap-action="zoom"
          :tap-delay="260"
          @tap="onStageTap"
          @swipe="onStageSwipe"
        />

        <div class="g-scrim" :class="{ hidden: !chromeVisible }"></div>

        <!-- 右侧悬浮操作按钮 -->
        <div class="gfloat-nav" :class="{ hidden: !chromeVisible }">
          <button class="icon-btn" title="看大图" aria-label="看大图" @click="lightbox = current">
            <AppIcon name="eye" :size="18" />
          </button>
          <button class="icon-btn" title="查看原图并保存" aria-label="查看原图并保存" @click="openOriginalViewer(current)">
            <AppIcon name="download" :size="18" />
          </button>
          <button class="icon-btn" title="保存当前画面" aria-label="保存当前画面" @click="saveCurrentFrame(current)">
            <AppIcon name="image" :size="18" />
          </button>
          <button class="icon-btn" title="查看来源" aria-label="查看来源" @click="openSource(current)">
            <AppIcon name="external" :size="18" />
          </button>
          <button class="icon-btn" :disabled="cursor <= 0" title="上一张" aria-label="上一张" @click="goBack">
            <AppIcon name="arrowUp" :size="18" />
          </button>
          <button class="icon-btn" title="下一张" aria-label="下一张" @click="advance">
            <AppIcon name="chevronDown" :size="18" />
          </button>
        </div>

        <!-- 底部悬浮信息面板与缩略图条 -->
        <div class="g-dock" :class="{ hidden: !chromeVisible }">
          <div class="ginfo" @wheel.stop>
            <div class="ginfo-top">
              <span class="pos">{{ position }} / {{ total }}</span>
              <span class="author">@{{ current.author || '匿名' }}</span>
            </div>

            <div class="ginfo-cap" @click="canExpandInfo && (infoExpanded = !infoExpanded)">
              <p class="cap" :class="{ clamped: !infoExpanded }">
                {{ current.caption || '（无配文）' }}
              </p>
              <span v-if="canExpandInfo" class="expand">
                {{ infoExpanded ? '收起' : '展开' }}
                <AppIcon :name="infoExpanded ? 'arrowUp' : 'chevronDown'" :size="12" />
              </span>
            </div>

            <div v-if="infoExpanded" class="ginfo-more">
              <div v-if="(current.tags || []).length" class="chips">
                <span v-for="t in current.tags" :key="t" class="chip">#{{ t }}</span>
              </div>
              <div class="dims">
                {{ current.width }}×{{ current.height }}
                <span v-if="current.likes"> · ♥ {{ current.likes }}</span>
              </div>
            </div>
          </div>

          <!-- 缩略图预览条：前后各 10 张，点击直接跳转 -->
          <div ref="thumbStrip" class="thumbs" @touchstart.stop @touchend.stop @wheel.stop>
            <button
              v-for="t in thumbs"
              :key="t.index"
              class="thumb"
              :class="{ on: t.index === cursor }"
              :aria-label="`第 ${t.index + 1} 张`"
              @click.stop="jumpTo(t.index)"
            >
              <img
                :src="t.photo.imageUrl"
                :alt="t.photo.caption || ''"
                referrerpolicy="no-referrer"
                loading="lazy"
                decoding="async"
              />
            </button>
          </div>
        </div>
      </template>
      <div v-else-if="!loading" class="empty">
        <span class="es-icon"><AppIcon name="sparkles" :size="26" /></span>
        <div class="empty-logo">流影 Flux</div>
        <p>{{ loadError ? '图库数据加载失败，请重试' : data.photos.length ? '没有匹配的图片' : '暂无图库数据' }}</p>
        <button v-if="loadError || !data.photos.length" class="btn" type="button" @click="load({ manual: true })">
          <AppIcon name="refresh" :size="15" /> {{ refreshing ? '正在刷新…' : '重新加载' }}
        </button>
        <button v-else class="btn" @click="showFilter = true">调整筛选</button>
      </div>
    </div>

    <!-- 筛选浮层（两视图共用） -->
    <transition name="slide">
      <div
        v-if="showFilter"
        ref="filterRef"
        class="filter-panel"
        role="dialog"
        aria-modal="true"
        aria-label="发现图库筛选"
        tabindex="-1"
        @wheel.stop
      >
        <div class="filter-head">
          <h2>发现图库</h2>
          <button class="icon-btn" aria-label="关闭筛选" @click="showFilter = false">
            <AppIcon name="close" :size="16" />
          </button>
        </div>
        <p class="muted">
          图片直链显示，来自 <a :href="data.source" target="_blank" rel="noopener">来源站</a>，仅供个人浏览，版权归原作者。
          <span v-if="data.fetchedAt">更新于 {{ formatGalleryDate(data.fetchedAt) }}</span>
          <span v-else>数据日期未知</span>
          <span v-if="freshness.stale" class="stale-inline">
            · 数据可能过时（{{ freshness.valid ? `已 ${freshness.ageDays} 天未更新` : '缺少有效日期' }}，超过 {{ GALLERY_STALE_DAYS }} 天阈值）
          </span>
          <br />内容为定期抓取的静态快照，非实时图库，不支持刷新出最新内容；元数据按日低频抓取，抓取失败时沿用上次数据；图片为外站直链，显示依赖来源站可用性。
        </p>
        <div class="search-box">
          <AppIcon name="search" :size="17" />
          <input v-model="query" placeholder="搜索配文 / 标签 / 作者" />
        </div>
        <div class="chips" v-if="tags.length">
          <button class="chip" :class="{ on: !selectedTag }" @click="selectedTag = ''">全部</button>
          <button
            v-for="t in tags"
            :key="t"
            class="chip"
            :class="{ on: selectedTag === t }"
            @click="selectedTag = t"
          >{{ t }}</button>
        </div>
        <p class="muted">当前 {{ filtered.length }} 张 · 瀑布流向下持续加载，全屏上下滑动切图，单击图片显隐浮层</p>
        <button class="btn block" @click="showFilter = false">返回浏览</button>
      </div>
    </transition>

    <!-- 灯箱（两视图共用）：虚化层铺底，主图铺满整屏，信息悬浮在底部 -->
    <div
      v-if="lightbox"
      ref="lightboxRef"
      class="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="查看大图"
      tabindex="-1"
    >
      <img
        class="lb-blur"
        :src="lightbox.imageUrl"
        referrerpolicy="no-referrer"
        aria-hidden="true"
      />
      <ZoomableImage
        :src="lightbox.imageUrl"
        :alt="lightbox.caption || ''"
        :aspect="lightbox.width && lightbox.height ? lightbox.width / lightbox.height : 0"
        :reset-key="lightbox.id"
        double-tap-action="zoom"
        :tap-delay="260"
        @tap="onLightboxTap"
      />
      <button class="close" aria-label="关闭" @click="lightbox = null">
        <AppIcon name="close" :size="18" />
      </button>
      <div class="lb-meta">
        <p>{{ lightbox.caption || '（无配文）' }}</p>
        <p class="muted">@{{ lightbox.author || '匿名' }} · {{ lightbox.width }}×{{ lightbox.height }}</p>
        <div class="chips">
          <span v-for="t in lightbox.tags" :key="t" class="chip">#{{ t }}</span>
        </div>
        <div class="lb-actions">
          <button class="btn" @click="openOriginalViewer(lightbox)">
            <AppIcon name="download" :size="15" /> 查看原图 / 保存
          </button>
          <button class="btn ghost" @click="openSource(lightbox)">查看来源</button>
        </div>
      </div>
    </div>

    <!-- 原图查看层：不拦截长按/右键，恢复系统原生「保存图片」能力（PWA 独立窗口同样可用） -->
    <div
      v-if="originalViewer"
      ref="originalRef"
      class="origin-viewer"
      role="dialog"
      aria-modal="true"
      aria-label="查看原图并保存"
      tabindex="-1"
      @touchstart.stop
      @touchmove.stop
    >
      <img
        :src="originalViewer.imageUrl"
        :alt="originalViewer.caption || '发现图库原图'"
        referrerpolicy="no-referrer"
        draggable="true"
      />
      <div class="ov-bar">
        <span class="ov-tip">长按图片保存到相册 · 桌面端右键另存为</span>
        <div class="ov-actions">
          <a
            class="btn sm"
            :href="originalViewer.imageUrl"
            target="_blank"
            rel="noopener noreferrer"
          >在浏览器打开</a>
          <button class="btn sm ghost" type="button" @click="originalViewer = null">关闭</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.gallery { position: relative; height: 100%; background: #000; overflow: hidden; }

/* ---------- 下拉刷新与加载反馈 ---------- */
.pull-tip {
  position: absolute;
  left: 50%;
  top: calc(56px + var(--safe-top));
  z-index: 12;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 14px;
  border-radius: 999px;
  border: 1px solid var(--glass-border);
  background: var(--glass-strong);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  color: #fff;
  font-size: 12px;
  white-space: nowrap;
  pointer-events: none;
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.pull-tip.dragging { transition: opacity 0.1s ease; }
.pull-tip.ready { border-color: rgba(255, 45, 85, 0.5); color: #ffb3c0; }
.pull-tip .spin { animation: flux-pull-spin 0.8s linear infinite; }
.loading-state {
  position: absolute;
  inset: 0;
  z-index: 8;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding-bottom: var(--tabbar-space);
  color: var(--text-2);
  font-size: 13px;
  pointer-events: none;
}
.loading-state p { margin: 0; }
.spinner {
  width: 26px;
  height: 26px;
  border: 2px solid var(--line);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: flux-pull-spin 0.8s linear infinite;
}
@keyframes flux-pull-spin { to { transform: rotate(360deg); } }

/* ---------- 悬浮顶部工具条 ---------- */
.toolbar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: calc(8px + var(--safe-top)) 10px 8px;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0.74) 0%, rgba(0, 0, 0, 0.36) 58%, rgba(0, 0, 0, 0) 100%);
  pointer-events: none;
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.toolbar > * { pointer-events: auto; }
.toolbar.hidden { opacity: 0; transform: translateY(-8px); }
.toolbar.hidden > * { pointer-events: none; }
.tools { display: flex; align-items: center; gap: 6px; margin-left: auto; flex: none; }

/* 快照说明：嵌入工具条左端，窄屏自动收缩/省略，不与右侧控件重叠 */
.snapshot-note {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 42%;
  padding: 4px 8px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 999px;
  background: rgba(12, 12, 16, 0.56);
  color: rgba(255, 255, 255, 0.78);
  font-size: 11px;
  line-height: 1.2;
  white-space: nowrap;
  overflow: hidden;
  backdrop-filter: blur(8px);
}
.snapshot-note .app-icon { flex: none; }
.snapshot-note span { overflow: hidden; text-overflow: ellipsis; }
.snapshot-note:active { background: rgba(12, 12, 16, 0.82); }
.count {
  font-size: 11.5px;
  color: rgba(255, 255, 255, 0.72);
  text-shadow: 0 1px 5px rgba(0, 0, 0, 0.6);
  white-space: nowrap;
}
.stale-badge {
  padding: 4px 8px;
  border: 1px solid rgba(255, 176, 32, 0.5);
  border-radius: 999px;
  background: rgba(92, 56, 10, 0.68);
  color: var(--warn);
  font-size: 11px;
  white-space: nowrap;
  backdrop-filter: blur(8px);
}
.stale-inline { color: var(--warn); }
.seg {
  display: inline-flex;
  align-items: center;
  height: 44px;
  border-radius: 999px;
  overflow: hidden;
  background: var(--glass);
  box-shadow: 0 0 0 1px var(--glass-border) inset;
  backdrop-filter: blur(16px) saturate(1.4);
  -webkit-backdrop-filter: blur(16px) saturate(1.4);
}
.seg button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 44px;
  padding: 0 12px;
  border: none;
  border-radius: 0;
  background: transparent;
  color: rgba(255, 255, 255, 0.82);
  font-size: 12.5px;
  white-space: nowrap;
  transition: background 0.15s ease, color 0.15s ease;
}
.seg button.on { background: var(--accent); color: #fff; }
.filter-btn {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  border: 1px solid var(--glass-border);
  background: var(--glass);
  color: #fff;
  backdrop-filter: blur(16px) saturate(1.4);
  -webkit-backdrop-filter: blur(16px) saturate(1.4);
}
.filter-btn.on { background: var(--accent); border-color: transparent; color: #fff; }

/* ---------- 瀑布流：图片铺满、配文标签浮层 ---------- */
.grid-scroll {
  position: absolute;
  inset: 0;
  overflow-y: auto;
  padding: calc(60px + var(--safe-top)) 3px calc(var(--tabbar-space) + 12px);
  -webkit-overflow-scrolling: touch;
  overscroll-behavior-y: contain;
}
.waterfall { columns: 2; column-gap: 3px; }
.tile {
  position: relative;
  break-inside: avoid;
  margin-bottom: 3px;
  aspect-ratio: 3 / 4;
  border-radius: 6px;
  overflow: hidden;
  background: var(--surface);
  cursor: pointer;
  transition: transform 0.16s ease;
}
.tile:active { transform: scale(0.985); }
.tile img { width: 100%; height: 100%; object-fit: cover; display: block; }
.tile-cap {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 26px 8px 7px;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0) 0%, rgba(0, 0, 0, 0.74) 100%);
  pointer-events: none;
}
.tile-cap .cap {
  margin: 0;
  font-size: 12px;
  line-height: 1.35;
  color: #fff;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.6);
}
.tile-cap .tags { display: flex; gap: 6px; flex-wrap: nowrap; overflow: hidden; }
.tile-cap .tag {
  font-size: 10px;
  color: #ffb3c0;
  white-space: nowrap;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.6);
}
.loader, .empty-inline { text-align: center; color: var(--text-3); font-size: 12px; padding: 18px 0; }
.empty-inline p { margin: 0 0 8px; }

/* ---------- 全屏单图：整屏舞台 + 悬浮层 ---------- */
.gfeed { position: absolute; inset: 0; z-index: 1; background: #000; user-select: none; overflow: hidden; }
/* 同一张图生成的虚化层铺满整屏，主图按 contain 完整展示 */
.blur-bg {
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

.g-scrim {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: var(--bottom-scrim-h);
  z-index: 2;
  pointer-events: none;
  background: var(--bottom-scrim);
  transition: opacity 0.2s ease;
}
.g-scrim.hidden { opacity: 0; }

/* 操作按钮悬浮在图片右侧，不占布局高度 */
.gfloat-nav {
  position: absolute;
  right: 10px;
  top: 50%;
  transform: translateY(-50%);
  z-index: 4;
  display: flex;
  flex-direction: column;
  gap: 10px;
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.gfloat-nav.hidden { opacity: 0; transform: translate(8px, -50%); pointer-events: none; }
.gfloat-nav .icon-btn {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  border-color: var(--glass-border);
  background: var(--glass);
  color: #fff;
  backdrop-filter: blur(16px) saturate(1.4);
  -webkit-backdrop-filter: blur(16px) saturate(1.4);
}
.gfloat-nav .icon-btn:disabled { opacity: 0.35; }

/* 底部悬浮信息面板 + 缩略图条 */
.g-dock {
  position: absolute;
  left: var(--bottom-inset);
  right: var(--bottom-inset);
  bottom: var(--content-bottom);
  max-width: var(--bottom-max-w);
  margin: 0 auto;
  z-index: 5;
  display: flex;
  flex-direction: column;
  gap: var(--bottom-gap);
  pointer-events: none;
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.g-dock > * { pointer-events: auto; }
.g-dock.hidden { opacity: 0; transform: translateY(10px); }
.g-dock.hidden > * { pointer-events: none; }
/* 信息区完全透明：不铺底色/模糊/卡片，仅靠多层文字阴影与底部渐变保证可读性 */
.ginfo {
  max-height: var(--bottom-panel-max-h);
  overflow-y: auto;
  padding: var(--bottom-panel-pad-y) var(--bottom-panel-pad-x) var(--bottom-panel-pad-b);
  border-radius: var(--bottom-radius);
  background: transparent;
  border: 1px solid transparent;
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  -webkit-overflow-scrolling: touch;
  color: var(--bottom-text);
  text-shadow: var(--bottom-text-shadow);
}
.ginfo .app-icon { filter: drop-shadow(0 1px 3px rgba(0, 0, 0, 0.85)); }
.ginfo-top { display: flex; align-items: center; gap: 10px; }
.pos { flex: none; font-size: var(--bottom-font-sm); color: var(--bottom-text-2); letter-spacing: 0.3px; }
.author {
  flex: 1;
  min-width: 0;
  font-size: var(--bottom-font-md);
  font-weight: 500;
  color: var(--bottom-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ginfo-cap {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 2px;
  padding: 4px 0;
  min-height: 32px;
  cursor: pointer;
}
.ginfo .cap {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: var(--bottom-font-lg);
  line-height: var(--bottom-line);
  color: var(--bottom-text);
  white-space: pre-wrap;
  word-break: break-word;
}
.ginfo .cap.clamped { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.expand {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 8px 0 8px 4px;
  font-size: var(--bottom-font-sm);
  color: var(--bottom-text-3);
}
.ginfo-more { margin-top: 4px; padding-top: 8px; border-top: 1px solid rgba(255, 255, 255, 0.2); }
.ginfo-more .chips { margin: 0 0 6px; gap: var(--bottom-gap); }
.ginfo-more .chip {
  padding: 3px 9px;
  border-color: var(--bottom-tag-border);
  background: transparent;
  color: var(--bottom-tag-color);
  font-size: var(--bottom-font-xs);
  line-height: 1.35;
}
.dims { font-size: var(--bottom-font-xs); color: var(--bottom-text-3); }

/* 缩略图条完全透明：去掉卡片底色、描边与模糊，仅保留缩略图自身 */
.thumbs {
  display: flex;
  gap: var(--bottom-gap);
  overflow-x: auto;
  overflow-y: hidden;
  padding: 5px 6px;
  border-radius: var(--bottom-radius);
  background: transparent;
  border: 1px solid transparent;
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
}
.thumbs::-webkit-scrollbar { display: none; }
.thumb {
  flex: none;
  width: 44px;
  height: 54px;
  padding: 0;
  border: 2px solid transparent;
  border-radius: 8px;
  overflow: hidden;
  background: #222;
  opacity: 0.84;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.55);
  transition: opacity 0.15s ease, border-color 0.15s ease, transform 0.15s ease;
}
.thumb.on {
  border-color: var(--accent);
  opacity: 1;
  transform: translateY(-1px);
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(255, 45, 85, 0.3);
}
.thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }

.empty {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: #fff;
  padding: 24px 24px calc(var(--tabbar-space) + 24px);
  text-align: center;
}
.empty .es-icon {
  width: 58px; height: 58px; display: grid; place-items: center; border-radius: 20px;
  background: var(--surface-2); border: 1px solid var(--line); color: var(--text-3);
}
.empty-logo { font-size: 26px; font-weight: 800; letter-spacing: 3px; margin-top: 2px; }
.empty p { margin: 0; color: var(--text-2); font-size: 13px; }

.muted { color: var(--text-2); font-size: 12px; margin: 0 0 8px; line-height: 1.6; }
.filter-panel {
  position: absolute;
  inset: 0;
  z-index: 20;
  background: var(--bg-page);
  padding: calc(20px + var(--safe-top)) 16px calc(var(--content-bottom) + 14px);
  overflow-y: auto;
}
.filter-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
.filter-head .icon-btn { width: 44px; height: 44px; border-radius: 50%; }
.filter-panel h2 { margin: 0; font-size: 20px; color: var(--text); }
.filter-panel .search-box { margin: 12px 0; }
.filter-panel .btn.block { margin-top: 14px; min-height: 44px; }

/* ---------- 灯箱：主图铺满整屏，信息悬浮在底部 ---------- */
.lightbox {
  position: fixed;
  inset: 0;
  z-index: 50;
  background: #000;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding: 0 var(--bottom-inset) calc(var(--safe-bottom) + var(--bottom-offset));
  overflow: hidden;
}
/* 底部渐变层：与刷图页/发现页全屏共用同一规范，保证透明底栏文字可读 */
.lightbox::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: var(--bottom-scrim-h);
  background: var(--bottom-scrim);
  pointer-events: none;
  z-index: 2;
}
.lb-blur {
  position: absolute;
  inset: -30px;
  width: calc(100% + 60px);
  height: calc(100% + 60px);
  object-fit: cover;
  filter: blur(32px) brightness(0.38) saturate(1.2);
  opacity: 0.9;
  pointer-events: none;
  z-index: 0;
}
.close {
  position: absolute;
  top: calc(10px + var(--safe-top));
  right: 10px;
  z-index: 4;
  width: 44px;
  height: 44px;
  display: grid;
  place-items: center;
  background: var(--glass-strong);
  border: 1px solid var(--glass-border);
  border-radius: 50%;
  color: var(--bottom-text);
  backdrop-filter: blur(16px) saturate(1.4);
  -webkit-backdrop-filter: blur(16px) saturate(1.4);
}
/* 底部信息与全站底部浮层统一：透明背景、同内边距/字号/阴影/宽度上限 */
.lb-meta {
  position: relative;
  z-index: 3;
  width: 100%;
  max-width: var(--bottom-max-w);
  max-height: var(--bottom-panel-max-h);
  overflow-y: auto;
  padding: var(--bottom-panel-pad-y) var(--bottom-panel-pad-x) var(--bottom-panel-pad-b);
  border-radius: var(--bottom-radius);
  background: transparent;
  border: 1px solid transparent;
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  color: var(--bottom-text);
  text-shadow: var(--bottom-text-shadow);
  -webkit-overflow-scrolling: touch;
}
.lb-meta p {
  margin: 0 0 3px;
  font-size: var(--bottom-font-lg);
  line-height: var(--bottom-line);
  color: var(--bottom-text);
  white-space: pre-wrap;
  word-break: break-word;
}
.lb-meta .muted {
  margin: 0 0 6px;
  color: var(--bottom-text-3);
  font-size: var(--bottom-font-md);
  line-height: var(--bottom-line);
}
.lb-meta .chips { justify-content: flex-start; flex-wrap: wrap; gap: var(--bottom-gap); margin: 6px 0 9px; }
.lb-meta .chip {
  padding: 3px 9px;
  border-color: var(--bottom-tag-border);
  background: transparent;
  color: var(--bottom-tag-color);
  font-size: var(--bottom-font-xs);
  line-height: 1.35;
}
.lb-actions { display: flex; gap: 8px; }
.lb-meta .btn {
  min-height: 44px;
  padding: 0 16px;
  font-size: var(--bottom-font-btn);
}
.lb-actions .btn { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
.slide-enter-active, .slide-leave-active { transition: transform 0.2s ease, opacity 0.2s ease; }
.slide-enter-from, .slide-leave-to { transform: translateY(100%); opacity: 0; }

/* 原图查看层：保留原生长按/右键菜单，绝不设置 callout:none / user-select:none / contextmenu.prevent */
.origin-viewer {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #000;
}
.origin-viewer img {
  max-width: 100%;
  max-height: calc(100% - 72px - var(--safe-bottom));
  object-fit: contain;
  display: block;
  pointer-events: auto;
  touch-action: auto;
  user-select: auto;
  -webkit-user-select: auto;
  -webkit-touch-callout: default;
  -webkit-user-drag: auto;
}
.ov-bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: calc(12px + var(--safe-bottom)) 14px 14px;
  background: linear-gradient(180deg, transparent 0%, rgba(0, 0, 0, 0.86) 60%);
  color: rgba(255, 255, 255, 0.82);
  font-size: 12px;
}
.ov-actions { display: flex; gap: 8px; }
.ov-actions .btn { text-decoration: none; }

@media (max-width: 430px) {
  .count { display: none; }
  .toolbar { padding-left: 8px; padding-right: 8px; }
  .seg button { padding: 0 10px; font-size: 12px; gap: 3px; }
  .tools { gap: 4px; }
}
@media (min-width: 720px) {
  .toolbar { padding-left: 16px; padding-right: 16px; }
  .waterfall { columns: 3; column-gap: 6px; }
  .tile { margin-bottom: 6px; border-radius: 8px; }
  .grid-scroll { padding-left: 6px; padding-right: 6px; }
  .gfloat-nav { right: 16px; }
}
@media (min-width: 1100px) {
  .waterfall { columns: 4; }
}
</style>
