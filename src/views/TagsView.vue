<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import { useCriticalTask } from '@/composables/useCriticalTask'
import { useSideMenu } from '@/composables/useSideMenu'
import AppIcon from '@/components/AppIcon.vue'

const store = useAppStore()
const { show } = useToast()
const router = useRouter()
const { open: menuOpen, openMenu } = useSideMenu()

const newName = ref('')
const newCategory = ref('')
const newColor = ref('#ff2d55')
const colors = ['#ff2d55', '#ff9f0a', '#ffd60a', '#30d158', '#2fd6a5', '#40c8e0', '#0a84ff', '#bf5af2', '#ff6b9d']
const counts = ref({})

const editingId = ref(null)
const editName = ref('')
const editCategory = ref('')
const editColor = ref('#ff2d55')
const confirmDeleteId = ref(null)
const mergingId = ref(null)
const mergeTargetId = ref('')

// 标签编辑中不自动刷新，避免丢失未保存修改
useCriticalTask('tag-editing', () => editingId.value !== null || mergingId.value !== null)

const groupedTags = computed(() => {
  const groups = new Map()
  for (const tag of store.tags) {
    const key = (tag.category || '').trim() || '未分组'
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(tag)
  }
  return [...groups.entries()]
    .map(([category, list]) => ({ category, list }))
    .sort((a, b) => {
      if (a.category === '未分组') return 1
      if (b.category === '未分组') return -1
      return a.category.localeCompare(b.category, 'zh-Hans-CN')
    })
})

async function refresh() {
  await store.loadTags()
  counts.value = await store.getTagCounts()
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
  await store.createTag(name, newColor.value, newCategory.value.trim())
  newName.value = ''
  newCategory.value = ''
  await refresh()
  show('标签已创建')
}

function startEdit(tag) {
  editingId.value = tag.id
  editName.value = tag.name
  editCategory.value = tag.category || ''
  editColor.value = tag.color || '#ff2d55'
  confirmDeleteId.value = null
  mergingId.value = null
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
  await store.updateTag({
    ...tag,
    name,
    color: editColor.value,
    category: editCategory.value.trim(),
  })
  editingId.value = null
  await refresh()
  show('标签已更新')
}

async function removeTag(id) {
  await store.deleteTag(id)
  confirmDeleteId.value = null
  await refresh()
  show('已删除（源标签已移除，图片保留）')
}

function startMerge(tag) {
  mergingId.value = tag.id
  mergeTargetId.value = ''
  confirmDeleteId.value = null
  editingId.value = null
}

async function confirmMerge(tag) {
  const target = store.tags.find((t) => t.id === mergeTargetId.value)
  if (!target) {
    show('先选择要合并到的标签')
    return
  }
  try {
    await store.mergeTags(tag.id, target.id)
    mergingId.value = null
    mergeTargetId.value = ''
    await refresh()
    show(`已将「${tag.name}」合并到「${target.name}」`)
  } catch (e) {
    show(e instanceof Error ? e.message : '合并失败')
  }
}

function searchTag(tag) {
  store.startSearchWith([tag.id])
  router.push('/library')
}

onMounted(refresh)
</script>

<template>
  <div class="page">
    <div class="page-head sub-head">
      <div class="head-left">
        <button
          class="back-btn"
          type="button"
          aria-label="打开二级菜单"
          :aria-expanded="menuOpen"
          @click="openMenu"
        >
          <AppIcon name="arrowLeft" :size="18" />
        </button>
        <div>
          <h1>标签</h1>
          <div class="sub">{{ store.tags.length }} 个标签 · 用于检索与个性推荐</div>
        </div>
      </div>
    </div>

    <div class="card create-card">
      <div class="create-row">
        <input v-model="newName" placeholder="新标签名，如「城市夜景」" @keyup.enter="addTag" />
      </div>
      <div class="category-row">
        <input v-model="newCategory" placeholder="分组/分类（可选），如「场景」" @keyup.enter="addTag" />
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
      <template v-for="group in groupedTags" :key="group.category">
        <div class="group-head">
          <span>{{ group.category }}</span>
          <span class="group-count">{{ group.list.length }} 个</span>
        </div>
        <div v-for="t in group.list" :key="t.id" class="tag-item">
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
            <button
              v-if="store.tags.length > 1"
              class="icon-btn"
              aria-label="合并标签"
              title="合并到其它标签"
              @click="startMerge(t)"
            >
              <AppIcon name="merge" :size="16" />
            </button>
            <button class="icon-btn danger" aria-label="删除标签" @click="confirmDeleteId = t.id">
              <AppIcon name="trash" :size="16" />
            </button>
          </template>

          <template v-else>
            <div class="edit-wrap">
              <input v-model="editName" placeholder="标签名" @keyup.enter="saveEdit(t)" />
              <input v-model="editCategory" placeholder="分组/分类（可选）" style="margin-top: 6px" />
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

          <div v-if="mergingId === t.id" class="merge-bar">
            <span>把「{{ t.name }}」合并到：</span>
            <select v-model="mergeTargetId" aria-label="选择合并目标标签">
              <option value="">选择目标标签…</option>
              <option v-for="other in store.tags.filter((x) => x.id !== t.id)" :key="other.id" :value="other.id">
                {{ other.name }}
              </option>
            </select>
            <div class="row">
              <button class="btn sm" :disabled="!mergeTargetId" @click="confirmMerge(t)">确认合并</button>
              <button class="btn sm ghost" @click="mergingId = null">取消</button>
            </div>
          </div>

          <div v-if="confirmDeleteId === t.id" class="confirm-bar">
            <span>删除「{{ t.name }}」？图片本身不会被删除。</span>
            <div class="row">
              <button class="btn sm danger" @click="removeTag(t.id)">确定删除</button>
              <button class="btn sm ghost" @click="confirmDeleteId = null">取消</button>
            </div>
          </div>
        </div>
      </template>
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
.category-row { display: flex; gap: 8px; margin-top: 8px; }
.category-row .btn { flex: none; }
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
.group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 8px;
  padding: 2px 4px;
  font-size: 12px;
  color: var(--text-3);
}
.group-head:first-child { margin-top: 0; }
.group-count { font-size: 11px; }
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
.merge-bar {
  width: 100%;
  margin-top: 2px;
  padding: 10px;
  border-radius: 10px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12.5px;
  color: var(--text-2);
}
.merge-bar select { padding: 8px 10px; font-size: 12.5px; border-radius: 9px; }
</style>
