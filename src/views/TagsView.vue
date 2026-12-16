<script setup>
import { onMounted, ref } from 'vue'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import { db } from '@/services/db'

const store = useAppStore()
const { show } = useToast()
const newName = ref('')
const newColor = ref('#ff3b5c')
const counts = ref({})

async function refresh() {
  await store.loadTags()
  counts.value = {}
  for (const t of store.tags) {
    counts.value[t.id] = (await db.imagesOfTag(t.id)).length
  }
}

async function addTag() {
  if (!newName.value.trim()) return
  if (store.tags.some((t) => t.name === newName.value.trim())) {
    show('标签已存在')
    return
  }
  await store.createTag(newName.value, newColor.value)
  newName.value = ''
  await refresh()
  show('标签已创建')
}

async function removeTag(id) {
  if (!window.confirm('删除该标签？图片本身不会被删除。')) return
  await store.deleteTag(id)
  await refresh()
}

async function renameTag(tag) {
  const name = window.prompt('新标签名', tag.name)
  if (!name || !name.trim()) return
  await store.updateTag({ ...tag, name: name.trim() })
  await refresh()
}

onMounted(refresh)
</script>

<template>
  <div class="page">
    <div class="card">
      <h2>标签管理</h2>
      <div class="row">
        <input v-model="newName" placeholder="新标签名" @keyup.enter="addTag" />
        <input v-model="newColor" type="color" style="width:48px;padding:4px" />
        <button class="btn" @click="addTag">添加</button>
      </div>
    </div>

    <div v-if="store.tags.length" class="list">
      <div v-for="t in store.tags" :key="t.id" class="item">
        <span class="dot" :style="{ background: t.color }"></span>
        <span class="name" @click="renameTag(t)">{{ t.name }}</span>
        <span class="muted">{{ counts[t.id] || 0 }} 张</span>
        <button class="btn sm ghost" @click="removeTag(t.id)">删除</button>
      </div>
    </div>
    <div v-else class="muted empty">还没有标签，先创建一个吧。</div>
  </div>
</template>

<style scoped>
.page { height: 100%; overflow-y: auto; padding: 16px; }
.card { background: #16161a; border: 1px solid rgba(255,255,255,.07); border-radius: 14px; padding: 16px; margin-bottom: 16px; }
h2 { margin: 0 0 12px; font-size: 18px; }
.list { display: flex; flex-direction: column; gap: 8px; }
.item { display: flex; align-items: center; gap: 10px; background: #16161a; border-radius: 12px; padding: 12px 14px; }
.dot { width: 14px; height: 14px; border-radius: 50%; flex: none; }
.name { flex: 1; font-weight: 600; cursor: pointer; }
.muted { color: #888; font-size: 12px; }
.empty { text-align: center; padding: 30px 0; }
</style>
