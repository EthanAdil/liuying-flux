<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import ImageTile from '@/components/ImageTile.vue'
import AppIcon from '@/components/AppIcon.vue'

const store = useAppStore()
const { show } = useToast()
const router = useRouter()

const query = ref('')
const selectedTags = ref([])
const tagOp = ref('or')
const favoriteOnly = ref(false)
const results = ref([])
const loading = ref(false)
let timer = 0

async function doSearch() {
  loading.value = true
  try {
    const ids = await store.searchImages({
      query: query.value,
      tagIds: selectedTags.value,
      tagOp: tagOp.value,
      favoriteOnly: favoriteOnly.value,
    })
    const byId = new Map(store.images.map((i) => [i.id, i]))
    results.value = ids.map((id) => byId.get(id)).filter(Boolean)
  } catch (e) {
    show(e instanceof Error ? e.message : '搜索失败')
  } finally {
    loading.value = false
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
}

function playFrom(index) {
  if (!results.value.length) return
  store.startFeedFrom(results.value.map((i) => i.id), index)
  router.push('/')
}

watch([query, selectedTags, tagOp, favoriteOnly], schedule, { deep: true })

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
        <input v-model="query" placeholder="搜索配文 / 文件名 / 标签" enterkeyhint="search" />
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
        <button
          v-if="query || selectedTags.length || favoriteOnly"
          class="link-btn clear-all"
          @click="clearAll"
        >清空条件</button>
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

    <div v-if="results.length" class="media-grid">
      <div v-for="(img, idx) in results" :key="img.id" class="media-cell" @click="playFrom(idx)">
        <ImageTile :image="img" />
      </div>
    </div>
    <div v-else class="empty-state">
      <span class="es-icon"><AppIcon name="search" :size="26" /></span>
      <h3>{{ loading ? '正在搜索…' : '没有匹配的图片' }}</h3>
      <p>换个关键词，或减少标签筛选条件再试试。</p>
      <button v-if="query || selectedTags.length || favoriteOnly" class="btn ghost" @click="clearAll">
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
.clear-all { margin-left: auto; }
.tag-line { margin-top: 10px; }
.dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
@media (min-width: 720px) {
  .search-panel { margin-left: calc(var(--page-pad) * -1); margin-right: calc(var(--page-pad) * -1); padding-left: var(--page-pad); padding-right: var(--page-pad); }
}
</style>
