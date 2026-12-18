<script setup>
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import { getDB } from '@/services/db'
import { useCriticalTask } from '@/composables/useCriticalTask'
import AppIcon from '@/components/AppIcon.vue'

const store = useAppStore()
const { show } = useToast()
const router = useRouter()

const newName = ref('')
const newColor = ref('#ff2d55')
const colors = ['#ff2d55', '#ff9f0a', '#ffd60a', '#30d158', '#2fd6a5', '#40c8e0', '#0a84ff', '#bf5af2', '#ff6b9d']
const counts = ref({})

const editingId = ref(null)
const editName = ref('')
const editColor = ref('#ff2d55')
const confirmDeleteId = ref(null)

// 标签编辑中不自动刷新，避免丢失未保存修改
useCriticalTask('tag-editing', () => editingId.value !== null)

async function refresh() {
  await store.loadTags()
  const rows = await (await getDB()).getAll('imageTags')
  const next = {}
  for (const row of rows) next[row.tagId] = (next[row.tagId] || 0) + 1
  counts.value = next
}

async function addTag() {
  const name = newName.value.trim()
  if (!name) {
    show('先写一个标签名')
    return
  }
  if (store.tags.some((t) => t.name.toLowerCase() === name.toLowerCase())) {
    show('标签已存在')
    return
  }
  await store.createTag(name, newColor.value)
  newName.value = ''
  await refresh()
  show('标签已创建')
}

function startEdit(tag) {
  editingId.value = tag.id
  editName.value = tag.name
  editColor.value = tag.color || '#ff2d55'
  confirmDeleteId.value = null
}

async function saveEdit(tag) {
  const name = editName.value.trim()
  if (!name) {
    show('标签名不能为空')
    return
  }
  if (store.tags.some((t) => t.id !== tag.id && t.name.toLowerCase() === name.toLowerCase())) {
    show('标签名已存在')
    return
  }
  await store.updateTag({ ...tag, name, color: editColor.value })
  editingId.value = null
  await refresh()
  show('标签已更新')
}

async function removeTag(id) {
  await store.deleteTag(id)
  confirmDeleteId.value = null
  await refresh()
  show('标签已删除')
}

function searchTag(tag) {
  store.startSearchWith([tag.id])
  router.push('/search')
}

onMounted(refresh)
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>标签</h1>
        <div class="sub">{{ store.tags.length }} 个标签 · 用于检索与个性推荐</div>
      </div>
    </div>

    <div class="card create-card">
      <div class="create-row">
        <input v-model="newName" placeholder="新标签名，如「城市夜景」" @keyup.enter="addTag" />
        <button class="btn" @click="addTag">
          <AppIcon name="plus" :size="16" />
          创建
        </button>
      </div>
      <div class="color-row">
        <button
          v-for="c in colors"
          :key="c"
          class="swatch"
          :class="{ on: newColor === c }"
          :style="{ background: c }"
          :aria-label="c"
          @click="newColor = c"
        ></button>
        <input v-model="newColor" type="color" class="color-input" aria-label="自定义颜色" />
      </div>
    </div>

    <div v-if="store.tags.length" class="tag-list">
      <div v-for="t in store.tags" :key="t.id" class="tag-item">
        <template v-if="editingId !== t.id">
          <span class="dot" :style="{ background: t.color }"></span>
          <div class="tag-main">
            <span class="tag-name">{{ t.name }}</span>
            <span class="tag-count">{{ counts[t.id] || 0 }} 张图片</span>
          </div>
          <button class="icon-btn" aria-label="检索该标签" @click="searchTag(t)">
            <AppIcon name="search" :size="16" />
          </button>
          <button class="icon-btn" aria-label="编辑标签" @click="startEdit(t)">
            <AppIcon name="sliders" :size="16" />
          </button>
          <button class="icon-btn danger" aria-label="删除标签" @click="confirmDeleteId = t.id">
            <AppIcon name="trash" :size="16" />
          </button>
        </template>

        <template v-else>
          <div class="edit-wrap">
            <input v-model="editName" placeholder="标签名" @keyup.enter="saveEdit(t)" />
            <div class="color-row">
              <button
                v-for="c in colors"
                :key="c"
                class="swatch sm"
                :class="{ on: editColor === c }"
                :style="{ background: c }"
                :aria-label="c"
                @click="editColor = c"
              ></button>
              <input v-model="editColor" type="color" class="color-input" aria-label="自定义颜色" />
            </div>
          </div>
          <div class="edit-actions">
            <button class="btn sm" @click="saveEdit(t)">保存</button>
            <button class="btn sm ghost" @click="editingId = null">取消</button>
          </div>
        </template>

        <div v-if="confirmDeleteId === t.id" class="confirm-bar">
          <span>删除「{{ t.name }}」？图片本身不会被删除。</span>
          <div class="row">
            <button class="btn sm danger" @click="removeTag(t.id)">确定删除</button>
            <button class="btn sm ghost" @click="confirmDeleteId = null">取消</button>
          </div>
        </div>
      </div>
    </div>

    <div v-else class="empty-state">
      <span class="es-icon"><AppIcon name="tag" :size="26" /></span>
      <h3>还没有标签</h3>
      <p>给图片打上标签后，就能按主题检索，也会让「个性推荐」更懂你。</p>
    </div>
  </div>
</template>

<style scoped>
.create-card { padding: 14px; }
.create-row { display: flex; gap: 8px; }
.create-row .btn { flex: none; }
.color-row { display: flex; align-items: center; gap: 8px; margin-top: 12px; flex-wrap: wrap; }
.swatch {
  width: 26px;
  height: 26px;
  padding: 0;
  border-radius: 50%;
  border: 2px solid transparent;
  transition: transform 0.14s ease, border-color 0.14s ease;
}
.swatch.sm { width: 22px; height: 22px; }
.swatch.on { border-color: #fff; transform: scale(1.08); }
.color-input { width: 38px; height: 30px; padding: 2px; border-radius: 8px; }

.tag-list { display: flex; flex-direction: column; gap: 8px; }
.tag-item {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 12px 14px;
  border-radius: var(--radius);
  background: var(--surface);
  border: 1px solid var(--line);
}
.dot { width: 12px; height: 12px; border-radius: 50%; flex: none; }
.tag-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.tag-name { font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tag-count { font-size: 11.5px; color: var(--text-3); }
.icon-btn { width: 34px; height: 34px; border-radius: 10px; }
.icon-btn.danger { color: #ff879b; }
.edit-wrap { flex: 1; min-width: 0; }
.edit-actions { display: flex; gap: 6px; width: 100%; justify-content: flex-end; }
.confirm-bar { width: 100%; }
</style>
