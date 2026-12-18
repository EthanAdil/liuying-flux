<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useToast } from '@/composables/useToast'
import { BASE_URL } from '@/config'
import AppIcon from '@/components/AppIcon.vue'

const { show } = useToast()
const data = ref({ photos: [], fetchedAt: '', source: '' })
const loading = ref(true)
const selectedTag = ref('')
const query = ref('')
const showFilter = ref(false)
const lightbox = ref(null)

const VIEW_KEY = 'flux.gallery.view'
const view = ref(localStorage.getItem(VIEW_KEY) === 'full' ? 'full' : 'grid')
function setView(v) {
  view.value = v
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
  cursor.value = index
}

// 切图后把当前缩略图滚动到预览条中央
watch(cursor, async () => {
  infoExpanded.value = false
  await nextTick()
  const strip = thumbStrip.value
  const el = strip?.querySelector('.thumb.on')
  if (!strip || !el) return
  strip.scrollTo({ left: el.offsetLeft - strip.clientWidth / 2 + el.clientWidth / 2, behavior: 'smooth' })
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
  if (cursor.value >= queue.value.length - 1) {
    refill()
    return
  }
  cursor.value++
}

function goBack() {
  if (!queue.value.length) return
  if (cursor.value <= 0) show('已经是第一张')
  else cursor.value--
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

async function load() {
  loading.value = true
  try {
    const res = await fetch(`${BASE_URL}gallery.json`)
    if (!res.ok) throw new Error('HTTP ' + res.status)
    data.value = await res.json()
    resetAll()
    if (view.value === 'full') advance()
  } catch (e) {
    show('图库数据加载失败：' + (e instanceof Error ? e.message : '未知错误'))
  } finally {
    loading.value = false
  }
}

function openSource(p) {
  window.open(p.sourceUrl, '_blank', 'noopener')
}

function onKey(e) {
  if (e.key === 'Escape') {
    if (lightbox.value) lightbox.value = null
    else showFilter.value = false
    return
  }
  if (view.value !== 'full' || showFilter.value || lightbox.value) return
  if (e.key === 'ArrowDown' || e.key === 'PageDown') advance()
  else if (e.key === 'ArrowUp' || e.key === 'PageUp') goBack()
}

let wheelLock = 0
function onWheel(e) {
  if (view.value !== 'full' || showFilter.value || lightbox.value) return
  const now = Date.now()
  if (now - wheelLock < 450 || Math.abs(e.deltaY) < 12) return
  wheelLock = now
  if (e.deltaY > 0) advance()
  else goBack()
}

let startX = 0
let startY = 0
let startTime = 0
let touchLock = 0
function onTouchStart(e) {
  if (view.value !== 'full' || showFilter.value || lightbox.value) return
  const t = e.touches[0]
  startX = t.clientX
  startY = t.clientY
  startTime = Date.now()
}
function onTouchEnd(e) {
  if (view.value !== 'full' || showFilter.value || lightbox.value) return
  const t = e.changedTouches[0]
  const dx = t.clientX - startX
  const dy = t.clientY - startY
  const dt = Math.max(1, Date.now() - startTime)
  const now = Date.now()
  if (now - touchLock < 380) return
  if (Math.abs(dx) > Math.abs(dy)) return
  const threshold = Math.min(90, Math.max(40, window.innerHeight * 0.08))
  const isFlick = Math.abs(dy) / dt > 0.45 && Math.abs(dy) > 24
  if (Math.abs(dy) < threshold && !isFlick) return
  touchLock = now
  if (dy < 0) advance()
  else goBack()
}

watch(filtered, () => {
  resetAll()
  if (view.value === 'full') advance()
})

onMounted(async () => {
  window.addEventListener('keydown', onKey)
  await load()
})
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="gallery">
    <!-- 视图顶部工具条 -->
    <div class="toolbar">
      <button class="title" @click="showFilter = !showFilter">
        <AppIcon name="sparkles" :size="16" />
        发现图库
        <AppIcon name="chevronDown" :size="14" class="chev" />
      </button>
      <div class="tools">
        <span class="count">{{ filtered.length }} 张</span>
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

    <!-- 瀑布流视图：一行两列，滚动到底自动加载下一批 -->
    <div v-show="view === 'grid'" ref="gridScroll" class="grid-scroll" @scroll.passive="onGridScroll">
      <p class="tip muted" v-if="data.fetchedAt">
        来自 <a :href="data.source" target="_blank" rel="noopener">来源站</a> · 更新于 {{ new Date(data.fetchedAt).toLocaleDateString() }} · 向下滚动持续加载
      </p>      <div class="waterfall">
        <div v-for="p in gridItems" :key="p._key" class="tile" @click="lightbox = p">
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
      <div v-else-if="!loading" class="empty-inline">没有匹配的图片</div>
    </div>

    <!-- 全屏单图视图：图片舞台与信息面板上下分区，互不遮挡 -->
    <div v-show="view === 'full'" class="gfeed">
      <template v-if="current">
        <div
          class="gstage"
          @wheel.prevent="onWheel"
          @touchstart.passive="onTouchStart"
          @touchend.passive="onTouchEnd"
        >
          <img
            class="blur-bg"
            :key="'bg-' + current.id"
            :src="current.imageUrl"
            referrerpolicy="no-referrer"
            aria-hidden="true"
          />
          <img
            :key="current.id"
            :src="current.imageUrl"
            :alt="current.caption || (current.tags || []).join(' ')"
            referrerpolicy="no-referrer"
            class="photo"
          />
        </div>

        <div class="ginfo">
          <div class="ginfo-top">
            <span class="pos">{{ position }} / {{ total }}</span>
            <span class="author">@{{ current.author || '匿名' }}</span>
            <div class="gnav">
              <button class="icon-btn" title="看大图" aria-label="看大图" @click="lightbox = current">
                <AppIcon name="eye" :size="15" />
              </button>
              <button class="icon-btn" title="查看来源" aria-label="查看来源" @click="openSource(current)">
                <AppIcon name="external" :size="15" />
              </button>
              <button class="icon-btn" :disabled="cursor <= 0" title="上一张" aria-label="上一张" @click="goBack">
                <AppIcon name="arrowUp" :size="15" />
              </button>
              <button class="icon-btn" title="下一张" aria-label="下一张" @click="advance">
                <AppIcon name="chevronDown" :size="15" />
              </button>
            </div>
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
        <div ref="thumbStrip" class="thumbs" @touchstart.stop @touchend.stop>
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
      </template>
      <div v-else-if="!loading" class="empty">
        <span class="es-icon"><AppIcon name="sparkles" :size="26" /></span>
        <div class="empty-logo">流影 Flux</div>
        <p>没有匹配的图片</p>
        <button class="btn" @click="showFilter = true">调整筛选</button>
      </div>
    </div>

    <!-- 筛选浮层（两视图共用） -->
    <transition name="slide">
      <div v-if="showFilter" class="filter-panel" @wheel.stop>
        <div class="filter-head">
          <h2>发现图库</h2>
          <button class="icon-btn" aria-label="关闭筛选" @click="showFilter = false">
            <AppIcon name="close" :size="16" />
          </button>
        </div>
        <p class="muted">
          图片直链显示，来自 <a :href="data.source" target="_blank" rel="noopener">来源站</a>，仅供个人浏览，版权归原作者。
          <span v-if="data.fetchedAt">更新于 {{ new Date(data.fetchedAt).toLocaleDateString() }}</span>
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
        <p class="muted">当前 {{ filtered.length }} 张 · 瀑布流向下持续加载，全屏上下滑动切图</p>
        <button class="btn block" @click="showFilter = false">返回浏览</button>
      </div>
    </transition>

    <!-- 灯箱（两视图共用）：同一张图的虚化层铺底，主图完整展示 -->
    <div v-if="lightbox" class="lightbox" @click.self="lightbox = null">
      <img
        class="lb-blur"
        :src="lightbox.imageUrl"
        referrerpolicy="no-referrer"
        aria-hidden="true"
      />
      <button class="close" aria-label="关闭" @click="lightbox = null">
        <AppIcon name="close" :size="18" />
      </button>
      <img class="lb-photo" :src="lightbox.imageUrl" referrerpolicy="no-referrer" />
      <div class="lb-meta">
        <p>{{ lightbox.caption || '（无配文）' }}</p>
        <p class="muted">@{{ lightbox.author || '匿名' }} · {{ lightbox.width }}×{{ lightbox.height }}</p>
        <div class="chips">
          <span v-for="t in lightbox.tags" :key="t" class="chip">#{{ t }}</span>
        </div>
        <button class="btn sm" @click="openSource(lightbox)">查看来源</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.gallery { position: relative; height: 100%; background: #000; display: flex; flex-direction: column; overflow: hidden; }
.toolbar {
  position: relative; z-index: 6; flex: none;
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: calc(10px + env(safe-area-inset-top, 0px)) 14px 10px;
  background: rgba(12, 12, 16, 0.94); backdrop-filter: blur(16px);
  border-bottom: 1px solid var(--line);
}
.title {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 6px 12px; border: 1px solid var(--line);
  border-radius: 999px; background: var(--surface-2); color: var(--text);
  font-size: 13px; font-weight: 600;
}
.title .chev { color: var(--text-3); }
.tools { display: flex; align-items: center; gap: 8px; }
.count { color: var(--text-3); font-size: 12px; }
.filter-btn { width: 34px; height: 34px; border-radius: 10px; }

.grid-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 0 8px 20px; -webkit-overflow-scrolling: touch; }
.tip { padding: 10px 4px; font-size: 12px; }
.tip a { color: #7dc4ff; }
.waterfall { columns: 2; column-gap: 8px; }
.tile {
  break-inside: avoid; margin-bottom: 8px; border-radius: 12px; overflow: hidden;
  background: var(--surface); cursor: pointer; border: 1px solid var(--line);
  transition: transform 0.16s ease;
}
.tile:active { transform: scale(0.985); }
.tile img { width: 100%; display: block; }
.tile-cap { padding: 7px 9px 9px; }
.cap { font-size: 12px; color: var(--text-2); display: block; margin-bottom: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tags { display: flex; gap: 6px; flex-wrap: wrap; }
.tag { font-size: 10px; color: #ff8299; }
.loader, .empty-inline { text-align: center; color: var(--text-3); font-size: 12px; padding: 18px 0; }

.gfeed { flex: 1; min-height: 0; display: flex; flex-direction: column; background: #000; user-select: none; }
.gstage { position: relative; flex: 1; min-height: 0; overflow: hidden; background: #000; touch-action: manipulation; }
/* 同一张图生成的虚化层铺满舞台，主图按 contain 完整展示 */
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
.gstage .photo { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; z-index: 1; }

/* 信息面板：位于图片下方，独立占位，不覆盖图片 */
.ginfo {
  flex: none;
  max-height: 36%;
  overflow-y: auto;
  padding: 10px 14px 12px;
  background: var(--bg-page);
  border-top: 1px solid var(--line);
  -webkit-overflow-scrolling: touch;
}
.ginfo-top { display: flex; align-items: center; gap: 10px; }
.pos { flex: none; font-size: 12px; color: var(--text-3); letter-spacing: 0.3px; }
.author {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gnav { flex: none; display: flex; gap: 4px; }
.gnav .icon-btn { width: 30px; height: 30px; border-radius: 8px; }
.ginfo-cap {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 8px;
  cursor: pointer;
}
.ginfo .cap {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--text);
  white-space: pre-wrap;
  word-break: break-word;
}
.ginfo .cap.clamped { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.expand {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 1px;
  font-size: 11px;
  color: var(--text-3);
}
.ginfo-more { margin-top: 8px; }
.ginfo-more .chips { margin: 0 0 6px; }
.dims { font-size: 11px; color: var(--text-3); }
.link { border: none; background: none; padding: 0; color: var(--text-3); font-size: 12px; }

.thumbs {
  flex: none;
  display: flex;
  gap: 6px;
  overflow-x: auto;
  overflow-y: hidden;
  padding: 8px 12px calc(8px + var(--safe-bottom));
  background: #0b0b0d;
  border-top: 1px solid var(--line);
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
}
.thumbs::-webkit-scrollbar { display: none; }
.thumb {
  flex: none; width: 44px; height: 56px; padding: 0; border: 2px solid transparent;
  border-radius: 7px; overflow: hidden; background: #222; opacity: .68;
  transition: opacity .15s ease, border-color .15s ease, transform .15s ease;
}
.thumb.on { border-color: var(--accent); opacity: 1; transform: translateY(-1px); }
.thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; color: #fff; padding: 24px; text-align: center; }
.empty .es-icon {
  width: 58px; height: 58px; display: grid; place-items: center; border-radius: 20px;
  background: var(--surface-2); border: 1px solid var(--line); color: var(--text-3);
}
.empty-logo { font-size: 26px; font-weight: 800; letter-spacing: 3px; margin-top: 2px; }
.empty p { margin: 0; color: var(--text-2); font-size: 13px; }

.muted { color: var(--text-2); font-size: 12px; margin: 0 0 8px; line-height: 1.6; }
.filter-panel { position: absolute; inset: 0; z-index: 20; background: var(--bg-page); padding: 20px 16px calc(24px + var(--safe-bottom)); overflow-y: auto; }
.filter-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
.filter-panel h2 { margin: 0; font-size: 20px; color: var(--text); }
.filter-panel .search-box { margin: 12px 0; }
.filter-panel .btn.block { margin-top: 14px; }
.lightbox {
  position: fixed; inset: 0; z-index: 50; background: #000;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  padding: 20px; overflow-y: auto;
}
.lb-blur {
  position: fixed;
  inset: -30px;
  width: calc(100% + 60px);
  height: calc(100% + 60px);
  object-fit: cover;
  filter: blur(32px) brightness(0.38) saturate(1.2);
  opacity: 0.9;
  pointer-events: none;
  z-index: 0;
}
.lb-photo {
  position: relative;
  z-index: 1;
  max-width: 100%;
  max-height: 68vh;
  object-fit: contain;
  border-radius: 8px;
}
.close {
  position: absolute; top: calc(16px + env(safe-area-inset-top, 0px)); right: 16px; z-index: 2;
  width: 38px; height: 38px; display: grid; place-items: center;
  background: rgba(255,255,255,.14); border: none; border-radius: 50%; color: #fff;
}
.lb-meta { position: relative; z-index: 1; color: #fff; margin-top: 14px; text-align: center; max-width: 520px; }
.lb-meta .chips { justify-content: center; margin-top: 8px; }
.slide-enter-active, .slide-leave-active { transition: transform .2s ease, opacity .2s ease; }
.slide-enter-from, .slide-leave-to { transform: translateY(100%); opacity: 0; }

@media (max-width: 430px) {
  .toolbar { padding-left: 10px; padding-right: 10px; }
  .count { display: none; }
  .seg button { padding: 6px 9px; font-size: 12px; }
  .title { padding: 6px 10px; font-size: 12.5px; }
}
</style>
