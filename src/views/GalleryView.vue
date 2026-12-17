<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useToast } from '@/composables/useToast'
import { BASE_URL } from '@/config'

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
  await nextTick()
  const strip = thumbStrip.value
  const el = strip?.querySelector('.thumb.on')
  if (!strip || !el) return
  strip.scrollTo({ left: el.offsetLeft - strip.clientWidth / 2 + el.clientWidth / 2, behavior: 'smooth' })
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
  // 在缩略图条上滚动时横向移动预览条，不切图
  const strip = thumbStrip.value
  if (strip && e.target instanceof Element && e.target.closest('.thumbs')) {
    strip.scrollLeft += e.deltaY + e.deltaX
    return
  }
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
      <button class="title" @click="showFilter = !showFilter">发现图库 ▾</button>
      <div class="tools">
        <span class="count">{{ filtered.length }} 张</span>
        <div class="switch">
          <button :class="{ on: view === 'grid' }" @click="setView('grid')">▦ 瀑布流</button>
          <button :class="{ on: view === 'full' }" @click="setView('full')">▣ 全屏</button>
        </div>
      </div>
    </div>

    <!-- 瀑布流视图：一行两列，滚动到底自动加载下一批 -->
    <div v-show="view === 'grid'" ref="gridScroll" class="grid-scroll" @scroll.passive="onGridScroll">
      <p class="tip muted" v-if="data.fetchedAt">
        来自 <a :href="data.source" target="_blank" rel="noopener">来源站</a> · 更新于 {{ new Date(data.fetchedAt).toLocaleDateString() }} · 向下滚动持续加载
      </p>
      <div class="waterfall">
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

    <!-- 全屏单图视图：上下滑动切换到底换一批 -->
    <div
      v-show="view === 'full'"
      class="gfeed"
      @wheel.prevent="onWheel"
      @touchstart.passive="onTouchStart"
      @touchend.passive="onTouchEnd"
    >
      <template v-if="current">
        <img
          :key="current.id"
          :src="current.imageUrl"
          :alt="current.caption || current.tags.join(' ')"
          referrerpolicy="no-referrer"
          class="photo"
        />
        <div class="gradient"></div>
        <div class="progress">{{ position }} / {{ total }}</div>
        <div class="info">
          <p class="cap">{{ current.caption || '（无配文）' }}</p>
          <p class="muted-small">@{{ current.author || '匿名' }} · {{ current.width }}×{{ current.height }}</p>
          <div class="chips">
            <span v-for="t in current.tags" :key="t" class="chip">#{{ t }}</span>
          </div>
          <div class="row">
            <button class="btn ghost" @click="lightbox = current">看大图</button>
            <button class="btn ghost" @click="openSource(current)">查看来源</button>
          </div>
        </div>
        <button class="nav next" @click="advance" aria-label="下一张">↓</button>
        <button class="nav prev" @click="goBack" aria-label="上一张">↑</button>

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
        <div class="empty-logo">流影 Flux</div>
        <p>没有匹配的图片</p>
        <button class="btn" @click="showFilter = true">调整筛选</button>
      </div>
    </div>

    <!-- 筛选浮层（两视图共用） -->
    <transition name="slide">
      <div v-if="showFilter" class="filter-panel" @wheel.stop>
        <h2>发现图库</h2>
        <p class="muted">
          图片直链显示，来自 <a :href="data.source" target="_blank" rel="noopener">来源站</a>，仅供个人浏览，版权归原作者。
          <span v-if="data.fetchedAt">更新于 {{ new Date(data.fetchedAt).toLocaleDateString() }}</span>
        </p>
        <input v-model="query" placeholder="搜索配文 / 标签 / 作者…" />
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
        <button class="btn" @click="showFilter = false">返回浏览</button>
      </div>
    </transition>

    <!-- 灯箱（两视图共用） -->
    <div v-if="lightbox" class="lightbox" @click.self="lightbox = null">
      <button class="close" @click="lightbox = null">✕</button>
      <img :src="lightbox.imageUrl" referrerpolicy="no-referrer" />
      <div class="lb-meta">
        <p>{{ lightbox.caption || '（无配文）' }}</p>
        <p class="muted">@{{ lightbox.author || '匿名' }} · {{ lightbox.width }}×{{ lightbox.height }}</p>
        <div class="chips">
          <span v-for="t in lightbox.tags" :key="t" class="chip">#{{ t }}</span>
        </div>
        <button class="btn" @click="openSource(lightbox)">查看来源</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.gallery { position: relative; height: 100%; background: #000; display: flex; flex-direction: column; overflow: hidden; }
.toolbar { position: relative; z-index: 6; flex: none; display: flex; align-items: center; justify-content: space-between; padding: 10px 14px; background: #101014; border-bottom: 1px solid rgba(255,255,255,.07); }
.title { background: rgba(255,255,255,.1); color: #fff; border: none; padding: 6px 12px; border-radius: 999px; font-size: 13px; cursor: pointer; }
.tools { display: flex; align-items: center; gap: 10px; }
.count { color: #888; font-size: 12px; }
.switch { display: flex; background: rgba(255,255,255,.08); border-radius: 999px; padding: 2px; }
.switch button { border: none; background: transparent; color: #aaa; font-size: 12px; padding: 5px 10px; border-radius: 999px; cursor: pointer; }
.switch button.on { background: #ff3b5c; color: #fff; }

.grid-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 0 8px 20px; -webkit-overflow-scrolling: touch; }
.tip { padding: 10px 4px; }
.waterfall { columns: 2; column-gap: 8px; }
.tile { break-inside: avoid; margin-bottom: 8px; border-radius: 10px; overflow: hidden; background: #16161a; cursor: pointer; }
.tile img { width: 100%; display: block; }
.tile-cap { padding: 7px 8px 9px; }
.cap { font-size: 12px; color: #ddd; display: block; margin-bottom: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tags { display: flex; gap: 6px; flex-wrap: wrap; }
.tag { font-size: 10px; color: #ff7a90; }
.loader, .empty-inline { text-align: center; color: #666; font-size: 12px; padding: 18px 0; }

.gfeed { position: relative; flex: 1; min-height: 0; background: #000; overflow: hidden; user-select: none; }
.photo { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
.gradient { position: absolute; inset: 0; pointer-events: none; background: linear-gradient(180deg, rgba(0,0,0,.5) 0%, transparent 20%, transparent 58%, rgba(0,0,0,.82) 100%); }
.progress { position: absolute; top: 14px; right: 16px; color: #ddd; font-size: 13px; z-index: 3; }
.info { position: absolute; left: 16px; right: 76px; bottom: 100px; color: #fff; z-index: 3; }
.muted-small { color: #aaa; font-size: 12px; margin: 0 0 8px; }
.chips { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 10px; }
.chip { font-size: 11px; color: #ff9aab; background: rgba(255,255,255,.08); padding: 4px 9px; border-radius: 999px; border: none; }
button.chip { cursor: pointer; }
button.chip.on { background: #ff3b5c; color: #fff; }
.row { display: flex; gap: 8px; }
.btn { background: #ff3b5c; color: #fff; border: none; border-radius: 10px; padding: 9px 14px; font-size: 13px; cursor: pointer; }
.btn.ghost { background: rgba(255,255,255,.14); }
.nav { position: absolute; right: 16px; z-index: 4; width: 44px; height: 44px; border-radius: 50%; border: none; background: rgba(255,255,255,.14); backdrop-filter: blur(6px); font-size: 20px; color: #fff; cursor: pointer; }
.nav.next { bottom: 106px; }
.nav.prev { bottom: 160px; }
.thumbs {
  position: absolute; left: 0; right: 0; bottom: 0; z-index: 5;
  display: flex; gap: 6px; overflow-x: auto; overflow-y: hidden;
  padding: 24px 12px calc(10px + env(safe-area-inset-bottom));
  background: linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,.75) 34%, rgba(0,0,0,.92) 100%);
  -webkit-overflow-scrolling: touch; scrollbar-width: none;
}
.thumbs::-webkit-scrollbar { display: none; }
.thumb {
  flex: none; width: 44px; height: 56px; padding: 0; border: 2px solid transparent;
  border-radius: 6px; overflow: hidden; background: #222; opacity: .7;
  transition: opacity .15s ease, border-color .15s ease;
}
.thumb.on { border-color: #ff3b5c; opacity: 1; }
.thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.empty { height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; color: #fff; }
.empty-logo { font-size: 34px; font-weight: 800; letter-spacing: 2px; }

.muted { color: #aaa; font-size: 12px; margin: 0 0 8px; line-height: 1.6; }
a { color: #6cf; }
.filter-panel { position: absolute; inset: 0; z-index: 8; background: #101014; padding: 20px; overflow-y: auto; }
.filter-panel h2 { margin: 0 0 6px; font-size: 18px; color: #fff; }
.filter-panel input { width: 100%; box-sizing: border-box; margin: 8px 0; padding: 10px 12px; border-radius: 10px; border: 1px solid rgba(255,255,255,.12); background: #1c1c22; color: #fff; }
.lightbox { position: fixed; inset: 0; background: rgba(0,0,0,.96); z-index: 50; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 20px; overflow-y: auto; }
.lightbox img { max-width: 100%; max-height: 70vh; object-fit: contain; }
.close { position: absolute; top: 16px; right: 16px; background: rgba(255,255,255,.15); border: none; border-radius: 50%; width: 36px; height: 36px; color: #fff; }
.lb-meta { color: #fff; margin-top: 12px; text-align: center; max-width: 520px; }
.slide-enter-active, .slide-leave-active { transition: transform .2s ease, opacity .2s ease; }
.slide-enter-from, .slide-leave-to { transform: translateY(100%); opacity: 0; }
</style>
