<script setup>
import { computed, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'

const props = defineProps({
  image: { type: Object, required: true },
  tags: { type: Array, default: () => [] },
  tagIds: { type: Array, default: () => [] },
  allTags: { type: Array, default: () => [] },
})
const emit = defineEmits(['confirm', 'toggleFav', 'setTags', 'next'])

const expanded = ref(false)
const editing = ref(false)
const draft = ref('')
const showTagEditor = ref(false)

watch(
  () => props.image.id,
  () => {
    expanded.value = false
    editing.value = false
    draft.value = ''
    showTagEditor.value = false
  },
)

const isCandidate = computed(() => props.image.captionStatus === 'candidate')
const shownText = computed(() =>
  isCandidate.value ? props.image.captionCandidate : props.image.caption,
)
const initial = computed(() =>
  (props.image.originalName || '图').replace(/\.[^.]+$/, '').slice(0, 1).toUpperCase(),
)
const canExpand = computed(() => shownText.value.length > 52 || props.tags.length > 3)
const visibleTags = computed(() => (expanded.value ? props.tags : props.tags.slice(0, 3)))

function startEdit() {
  draft.value = shownText.value
  editing.value = true
  showTagEditor.value = false
}

function save() {
  emit('confirm', draft.value)
  editing.value = false
}

function toggleTag(id) {
  const next = props.tagIds.includes(id)
    ? props.tagIds.filter((t) => t !== id)
    : [...props.tagIds, id]
  emit('setTags', next)
}
</script>

<template>
  <div class="caption">
    <div class="head">
      <span class="avatar">{{ initial }}</span>
      <div class="who">
        <span class="name">{{ image.originalName }}</span>
        <span class="role">{{ isCandidate ? '候选配文 · 待确认' : '本地图库' }}</span>
      </div>

      <div class="quick">
        <button
          class="icon-btn q"
          :class="{ on: image.isFavorite }"
          :title="image.isFavorite ? '取消喜欢' : '喜欢'"
          :aria-label="image.isFavorite ? '取消喜欢' : '喜欢'"
          @click="emit('toggleFav')"
        >
          <AppIcon :name="image.isFavorite ? 'heartFill' : 'heart'" :size="18" />
        </button>
        <button
          class="icon-btn q"
          :class="{ on: showTagEditor }"
          title="选择标签"
          aria-label="选择标签"
          @click="showTagEditor = !showTagEditor"
        >
          <AppIcon name="tag" :size="17" />
        </button>
        <button class="icon-btn q" title="编辑配文" aria-label="编辑配文" @click="startEdit">
          <AppIcon name="sliders" :size="17" />
        </button>
        <button class="icon-btn q" title="下一张" aria-label="下一张" @click="emit('next')">
          <AppIcon name="chevronDown" :size="18" />
        </button>
      </div>
    </div>

    <template v-if="!editing">
      <p class="text" :class="{ clamped: !expanded && canExpand }">
        {{ shownText || '还没有配文，点右上角编辑补充一句' }}
      </p>

      <div v-if="visibleTags.length" class="chips">
        <span v-for="t in visibleTags" :key="t.id" class="chip"># {{ t.name }}</span>
      </div>

      <div class="foot">
        <button v-if="canExpand" class="link" @click="expanded = !expanded">
          {{ expanded ? '收起' : '展开全部' }}
        </button>
        <button
          v-if="isCandidate && shownText"
          class="btn xs adopt"
          @click="emit('confirm', shownText)"
        >采纳候选配文</button>
      </div>
    </template>

    <template v-else>
      <textarea v-model="draft" rows="3" placeholder="写点配文…" @click.stop></textarea>
      <div class="row edit-actions">
        <button class="btn sm" @click="save">保存</button>
        <button class="btn sm ghost" @click="editing = false">取消</button>
      </div>
    </template>

    <div v-if="showTagEditor" class="tag-editor">
      <div class="tag-editor-head">
        <span>选择标签</span>
        <button class="link" @click="showTagEditor = false">完成</button>
      </div>
      <div v-if="allTags.length" class="chips">
        <button
          v-for="t in allTags"
          :key="t.id"
          class="chip"
          :class="{ on: tagIds.includes(t.id) }"
          @click="toggleTag(t.id)"
        ># {{ t.name }}</button>
      </div>
      <p v-else class="muted">还没有标签，去「标签」页创建</p>
    </div>
  </div>
</template>

<style scoped>
.caption {
  position: relative;
  max-width: 780px;
  margin: 0 auto;
  padding: 12px 16px 14px;
  color: #fff;
}
.head { display: flex; align-items: center; gap: 9px; }
.avatar {
  width: 32px; height: 32px; flex: none;
  display: grid; place-items: center;
  border-radius: 50%;
  background: linear-gradient(135deg, var(--accent), #ff7a3d);
  font-size: 13px; font-weight: 800;
}
.who { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.name { font-size: 13.5px; font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.role { font-size: 10.5px; color: var(--text-3); }

.quick { flex: none; display: flex; align-items: center; gap: 6px; }
.q {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  color: var(--text-2);
}
.q.on { color: var(--accent); background: var(--accent-soft); border-color: rgba(255, 45, 85, 0.4); }

.text {
  margin: 10px 0 0;
  font-size: 14px;
  line-height: 1.6;
  color: var(--text);
  white-space: pre-wrap;
  word-break: break-word;
}
.clamped { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }

.chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 9px; }
.chip {
  padding: 3px 9px; border-radius: 999px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  font-size: 11px; color: #ffb3c2;
}
button.chip.on {
  background: var(--accent-soft);
  border-color: rgba(255, 45, 85, 0.45);
  color: #ff8299;
}

.foot { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 9px; }
.link {
  border: none; background: none; padding: 0;
  color: var(--text-3); font-size: 12px;
}
.link:active { color: var(--text); }
.adopt { margin-left: auto; }

textarea { width: 100%; margin-top: 10px; background: var(--surface-2); }
.edit-actions { margin-top: 8px; }

.tag-editor {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--surface-2);
  border: 1px solid var(--line);
}
.tag-editor-head {
  display: flex; align-items: center; justify-content: space-between;
  font-size: 12px; color: var(--text-2); margin-bottom: 8px;
}
.muted { margin: 0; font-size: 12px; color: var(--text-3); }
</style>
