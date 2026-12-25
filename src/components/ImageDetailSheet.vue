<script setup>
import { computed, nextTick, onMounted, ref } from 'vue'
import { useImageUrl } from '@/composables/useImageUrl'
import AppIcon from '@/components/AppIcon.vue'
import LikeHeart from '@/components/LikeHeart.vue'

const props = defineProps({
  image: { type: Object, required: true },
  tagIds: { type: Array, default: () => [] },
  allTags: { type: Array, default: () => [] },
  startEditing: { type: Boolean, default: false },
  focus: { type: String, default: '' }, // '' | 'tags'
})
const emit = defineEmits(['close', 'confirm', 'setTags', 'toggleFav'])

const editing = ref(props.startEditing)
const draft = ref(props.image.caption || props.image.captionCandidate || '')
const tagSection = ref(null)
const thumbPath = computed(() => props.image.thumbSmall)
const thumbRevision = computed(() => props.image.derivedVersion || 0)
const { url } = useImageUrl(thumbPath, thumbRevision)

onMounted(() => {
  if (props.focus === 'tags') {
    nextTick(() => tagSection.value?.scrollIntoView({ block: 'center', behavior: 'smooth' }))
  }
})

const isCandidate = computed(() => props.image.captionStatus === 'candidate')
const captionText = computed(() => props.image.caption || props.image.captionCandidate || '')

function startEdit() {
  draft.value = captionText.value
  editing.value = true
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

function fmtSize(bytes) {
  if (!bytes) return '—'
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`
}
</script>

<template>
  <div class="sheet-mask" @click.self="emit('close')">
    <div class="sheet detail-sheet">
      <div class="sheet-grabber"></div>
      <div class="sheet-head">
        <span class="sheet-title">图片详情</span>
        <button class="sheet-close" aria-label="关闭" @click="emit('close')">
          <AppIcon name="close" :size="16" />
        </button>
      </div>

      <div class="file-row">
        <img v-if="url" :src="url" class="thumb" alt="" />
        <div class="file-meta">
          <span class="file-name">{{ image.originalName }}</span>
          <span class="file-sub">{{ image.width }}×{{ image.height }} · {{ fmtSize(image.size) }}</span>
        </div>
        <LikeHeart
          class="icon-btn"
          :class="{ on: image.isFavorite }"
          :active="!!image.isFavorite"
          :size="18"
          :title="image.isFavorite ? '取消喜欢' : '喜欢'"
          aria-label="喜欢"
          @toggle="emit('toggleFav')"
        />
      </div>

      <div class="sheet-section">
        <div class="sheet-label">配文</div>
        <template v-if="editing">
          <textarea v-model="draft" rows="4" placeholder="写点配文…"></textarea>
          <div class="row" style="margin-top: 8px">
            <button class="btn sm" @click="save">保存配文</button>
            <button class="btn sm ghost" @click="editing = false">取消</button>
          </div>
        </template>
        <template v-else>
          <p class="full-text" :class="{ empty: !captionText }">
            {{ captionText || '还没有配文' }}
          </p>
          <div class="row wrap" style="margin-top: 8px">
            <button class="btn sm ghost" @click="startEdit">
              <AppIcon name="sliders" :size="14" />
              编辑配文
            </button>
            <button
              v-if="isCandidate && captionText"
              class="btn sm"
              @click="emit('confirm', captionText)"
            >采纳候选配文</button>
          </div>
        </template>
      </div>

      <div ref="tagSection" class="sheet-section">
        <div class="sheet-label">标签</div>
        <div v-if="allTags.length" class="chips">
          <button
            v-for="t in allTags"
            :key="t.id"
            class="chip"
            :class="{ on: tagIds.includes(t.id) }"
            @click="toggleTag(t.id)"
          >
            <span class="dot" :style="{ background: t.color }"></span>
            {{ t.name }}
          </button>
        </div>
        <p v-else class="muted">还没有标签，去「标签」页创建。</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.detail-sheet { max-height: 82vh; }
.file-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px;
  border-radius: 12px;
  background: var(--surface-2);
  border: 1px solid var(--line);
}
.thumb { width: 52px; height: 52px; flex: none; border-radius: 8px; object-fit: cover; background: #000; }
.file-meta { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.file-name { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-sub { font-size: 11.5px; color: var(--text-3); }
.full-text {
  margin: 0;
  font-size: 14px;
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--text);
}
.full-text.empty { color: var(--text-3); }
.dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
.muted { margin: 0; font-size: 12.5px; color: var(--text-3); }
</style>
