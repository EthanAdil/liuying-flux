<script setup>
import { ref, watch } from 'vue'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import ImageTile from '@/components/ImageTile.vue'

const store = useAppStore()
const { show } = useToast()

const query = ref('')
const selectedTags = ref([])
const tagOp = ref('or')
const favoriteOnly = ref(false)
const results = ref([])
const searched = ref(false)

async function doSearch() {
  const ids = await store.searchImages({
    query: query.value,
    tagIds: selectedTags.value,
    tagOp: tagOp.value,
    favoriteOnly: favoriteOnly.value,
  })
  const byId = new Map(store.images.map((i) => [i.id, i]))
  results.value = ids.map((id) => byId.get(id)).filter(Boolean)
  searched.value = true
}

function toggleTag(id) {
  selectedTags.value = selectedTags.value.includes(id)
    ? selectedTags.value.filter((t) => t !== id)
    : [...selectedTags.value, id]
}

function playFrom(index) {
  store.startFeedFrom(results.value.map((i) => i.id), index)
  show('已从当前结果开始刷图')
  window.location.hash = '#/'
}

watch([query, selectedTags, tagOp, favoriteOnly], () => {
  // 条件变化时不清空结果，由用户点「搜索」刷新，避免频繁查询
})
</script>

<template>
  <div class="page">
    <div class="card">
      <div class="row">
        <input v-model="query" placeholder="搜索配文 / 文件名…" @keyup.enter="doSearch" />
        <button class="btn" @click="doSearch">搜索</button>
      </div>
      <div class="filters">
        <label class="inline">
          <input type="checkbox" v-model="favoriteOnly" style="width:auto" /> 仅收藏
        </label>
        <div class="seg">
          <button :class="{ on: tagOp === 'or' }" @click="tagOp = 'or'">任一标签</button>
          <button :class="{ on: tagOp === 'and' }" @click="tagOp = 'and'">全部标签</button>
        </div>
      </div>
      <div class="chips" v-if="store.tags.length">
        <button
          v-for="t in store.tags"
          :key="t.id"
          class="chip"
          :class="{ on: selectedTags.includes(t.id) }"
          @click="toggleTag(t.id)"
        >{{ t.name }}</button>
      </div>
    </div>

    <p class="muted" v-if="searched">找到 {{ results.length }} 张</p>
    <div class="grid">
      <div v-for="(img, idx) in results" :key="img.id" class="tile-wrap" @click="playFrom(idx)">
        <ImageTile :image="img" />
      </div>
    </div>
    <div v-if="searched && !results.length" class="muted empty">没有匹配的图片</div>
  </div>
</template>

<style scoped>
.page { height: 100%; overflow-y: auto; padding: 16px; }
.card { background: #16161a; border: 1px solid rgba(255,255,255,.07); border-radius: 14px; padding: 16px; margin-bottom: 16px; }
.filters { display: flex; justify-content: space-between; align-items: center; margin: 12px 0; gap: 8px; flex-wrap: wrap; }
.inline { display: flex; align-items: center; gap: 6px; font-size: 13px; color: #ccc; }
.seg { display: flex; gap: 4px; }
.seg button { background: rgba(255,255,255,.08); border: none; color: #ccc; padding: 6px 10px; border-radius: 8px; font-size: 12px; }
.seg button.on { background: #ff3b5c; color: #fff; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: 8px; }
.tile-wrap { cursor: pointer; }
.muted { color: #888; font-size: 13px; }
.empty { text-align: center; padding: 30px 0; }
</style>
