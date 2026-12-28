<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import { useInfiniteSentinel, useProgressiveList } from '@/composables/useProgressiveList'
import ImageTile from '@/components/ImageTile.vue'
import AppIcon from '@/components/AppIcon.vue'

const store = useAppStore()
const { show } = useToast()
const router = useRouter()

const query = ref('')
const selectedTags = ref([])
const tagOp = ref('or')
const favoriteOnly = ref(false)
const sortBy = ref('auto') // auto | relevance | newest | oldest | takenAt | name
const showMore = ref(false)
const dateFrom = ref('')
const dateTo = ref('')
const source = ref('')
const results = ref([])
const loading = ref(false)
let timer = 0
let searchSeq = 0

const { shown: visibleResults, hasMore, loadMore, reset: resetPaging } = useProgressiveList(
  results,
  { pageSize: 60 },
)
const moreBtn = ref(null)
useInfiniteSentinel(moreBtn, loadMore)

const advancedCount = computed(
  () => [dateFrom.value, dateTo.value, source.value.trim()].filter(Boolean).length,
)
const hasAnyFilter = computed(
  () =>
    !!query.value.trim() ||
    selectedTags.value.length > 0 ||
    favoriteOnly.value ||
    sortBy.value !== 'auto' ||
    advancedCount.value > 0,
)

function toTs(dateStr, endOfDay = false) {
  if (!dateStr) return undefined
  const d = new Date(`${dateStr}T${endOfDay ? '23:59:59.999' : '00:00:00'}`)
  return Number.isNaN(d.getTime()) ? undefined : d.getTime()
}

async function doSearch() {
  const seq = ++searchSeq
  loading.value = true
  try {
    const ids = await store.searchImages({
      query: query.value,
      tagIds: selectedTags.value,
      tagOp: tagOp.value,
      favoriteOnly: favoriteOnly.value,
      sort: sortBy.value === 'auto' ? undefined : sortBy.value,
      dateFrom: toTs(dateFrom.value, false),
      dateTo: toTs(dateTo.value, true),
      source: source.value,
    })
    if (seq !== searchSeq) return
    const byId = new Map(store.images.map((i) => [i.id, i]))
    results.value = ids.map((id) => byId.get(id)).filter(Boolean)
    resetPaging()
  } catch (e) {
    if (seq === searchSeq) show(e instanceof Error ? e.message : '搜索失败')
  } finally {
    if (seq === searchSeq) loading.value = false
  }
}

function schedule() {
  clearTimeout(timer)
  timer = window.setTimeout(doSearch, 220)
}

function toggleTag(id) {
  selectedTags.value = selectedTags.value.includes(id)
    ? selectedTags.value.filter((t) => t !== id)
    : [...selectedTags.value, id]
}

function clearAll() {
  query.value = ''
  selectedTags.value = []
  favoriteOnly.value = false
  tagOp.value = 'or'
  sortBy.value = 'auto'
  dateFrom.value = ''
  dateTo.value = ''
  source.value = ''
  showMore.value = false
}

function playFrom(index) {
  if (!results.value.length) return
  store.startFeedFrom(results.value.map((i) => i.id), index)
  router.push('/')
}

watch(
  [query, selectedTags, tagOp, favoriteOnly, sortBy, dateFrom, dateTo, source],
  schedule,
  { deep: true },
)

onMounted(async () => {
  try {
    await store.initialize()
  } catch {
    /* 初始化错误由 App 统一提示 */
  }
  const preset = store.consumePendingSearch()
  if (preset?.tagIds?.length) {
    selectedTags.value = preset.tagIds.filter((id) => store.tags.some((t) => t.id === id))
  }
  await doSearch()
})
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>检索</h1>
        <div class="sub">{{ loading ? '正在搜索…' : `${results.length} 张结果` }}</div>
      </div>
      <div class="head-actions">
        <button v-if="results.length" class="btn sm outline" @click="playFrom(0)">
          <AppIcon name="play" :size="14" />
          从这里刷图
        </button>
      </div>
    </div>

    <div class="search-panel">
      <div class="search-box">
        <AppIcon name="search" :size="18" />
        <input v-model="query" placeholder="搜索配文 / 标签 / 文件名" enterkeyhint="search" />
        <button v-if="query" class="clear" aria-label="清空" @click="query = ''">
          <AppIcon name="close" :size="14" />
        </button>
      </div>

      <div class="filter-line">
        <button class="chip" :class="{ on: favoriteOnly }" @click="favoriteOnly = !favoriteOnly">
          <AppIcon name="heart" :size="13" />
          仅收藏
        </button>
        <div v-if="selectedTags.length > 1" class="seg">
          <button :class="{ on: tagOp === 'or' }" @click="tagOp = 'or'">任一标签</button>
          <button :class="{ on: tagOp === 'and' }" @click="tagOp = 'and'">全部标签</button>
        </div>
        <select v-model="sortBy" class="sort-select" aria-label="排序方式">
          <option value="auto">默认排序</option>
          <option value="relevance">相关度优先</option>
          <option value="newest">最新导入</option>
          <option value="oldest">最早导入</option>
          <option value="takenAt">拍摄时间</option>
          <option value="name">名称</option>
        </select>
        <button class="link-btn more-toggle" :class="{ on: showMore || advancedCount > 0 }" @click="showMore = !showMore">
          <AppIcon name="filter" :size="14" />
          更多筛选{{ advancedCount ? `（${advancedCount}）` : '' }}
        </button>
        <button v-if="hasAnyFilter" class="link-btn clear-all" @click="clearAll">清空条件</button>
      </div>

      <div v-if="showMore" class="adv-panel">
        <label class="adv-field">
          <span>导入起始日期</span>
          <input v-model="dateFrom" type="date" />
        </label>
        <label class="adv-field">
          <span>导入结束日期</span>
          <input v-model="dateTo" type="date" />
        </label>
        <label class="adv-field adv-wide">
          <span>来源链接包含</span>
          <input v-model="source" placeholder="域名 / 链接片段" enterkeyhint="search" />
        </label>
      </div>

      <div v-if="store.tags.length" class="chips scroll tag-line">
        <button
          v-for="t in store.tags"
          :key="t.id"
          class="chip"
          :class="{ on: selectedTags.includes(t.id) }"
          @click="toggleTag(t.id)"
        >
          <span class="dot" :style="{ background: t.color }"></span>
          {{ t.name }}
        </button>
      </div>
    </div>

    <div v-if="visibleResults.length" class="media-grid">
      <div
        v-for="(img, idx) in visibleResults"
        :key="img.id"
        class="media-cell"
        @click="playFrom(idx)"
      >
        <ImageTile :image="img" />
      </div>
    </div>
    <button
      v-if="hasMore"
      ref="moreBtn"
      class="btn ghost sm block more-btn"
      @click="loadMore"
    >
      加载更多（已显示 {{ visibleResults.length }} / {{ results.length }}）
    </button>
    <div v-if="!results.length" class="empty-state">
      <span class="es-icon"><AppIcon name="search" :size="26" /></span>
      <h3>{{ loading ? '正在搜索…' : '没有匹配的图片' }}</h3>
      <p>换个关键词，或减少筛选条件再试试。</p>
      <button v-if="hasAnyFilter" class="btn ghost" @click="clearAll">
        清空筛选条件
      </button>
    </div>
  </div>
</template>

<style scoped>
.search-panel {
  margin: 0 calc(var(--page-pad) * -1) 10px;
  padding: 0 var(--page-pad) 8px;
}
.filter-line { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 10px; }
.sort-select {
  width: auto;
  min-width: 106px;
  padding: 7px 10px;
  border-radius: 999px;
  font-size: 12px;
  background: var(--surface-2);
}
.more-toggle { color: var(--text-2); }
.more-toggle.on { color: var(--accent-2); }
.more-toggle .app-icon { flex: none; }
.clear-all { margin-left: auto; }
.adv-panel {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
  padding: 10px;
  border-radius: 12px;
  background: var(--surface);
  border: 1px solid var(--line);
}
.adv-field { display: flex; flex-direction: column; gap: 4px; flex: 1 1 140px; min-width: 0; }
.adv-field span { font-size: 11.5px; color: var(--text-3); }
.adv-field input { padding: 8px 10px; font-size: 12.5px; border-radius: 9px; }
.adv-wide { flex-basis: 220px; }
.tag-line { margin-top: 10px; }
.dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
.more-btn { margin-top: 10px; }
@media (min-width: 720px) {
  .search-panel { margin-left: calc(var(--page-pad) * -1); margin-right: calc(var(--page-pad) * -1); padding-left: var(--page-pad); padding-right: var(--page-pad); }
}
</style>
