<script setup>
import { computed, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'

const props = defineProps({
  image: { type: Object, required: true },
  tags: { type: Array, default: () => [] },
})
const emit = defineEmits(['confirm'])

const expanded = ref(false)
const editing = ref(false)
const draft = ref('')

watch(
  () => props.image.id,
  () => {
    expanded.value = false
    editing.value = false
    draft.value = ''
  },
)

const isCandidate = computed(() => props.image.captionStatus === 'candidate')
const shownText = computed(() =>
  isCandidate.value ? props.image.captionCandidate : props.image.caption,
)
const initial = computed(() =>
  (props.image.originalName || '图').replace(/\.[^.]+$/, '').slice(0, 1).toUpperCase(),
)

function startEdit() {
  draft.value = shownText.value
  editing.value = true
}

function save() {
  emit('confirm', draft.value)
  editing.value = false
}
</script>

<template>
  <div class="caption" @click.stop>
    <div class="author">
      <span class="avatar">{{ initial }}</span>
      <div class="author-meta">
        <span class="name">{{ image.originalName }}</span>
        <span class="role">{{ isCandidate ? '候选配文 · 待确认' : '本地图库' }}</span>
      </div>
    </div>

    <template v-if="!editing">
      <p class="text" :class="{ clamped: !expanded && shownText.length > 64 }">
        {{ shownText || '还没有配文，点「编辑」补充一句' }}
      </p>

      <div v-if="tags.length" class="chips">
        <span v-for="t in tags" :key="t.id" class="chip"># {{ t.name }}</span>
      </div>

      <div class="controls">
        <button v-if="shownText.length > 64" class="link" @click="expanded = !expanded">
          {{ expanded ? '收起' : '展开' }}
        </button>
        <button class="link" @click="startEdit">
          <AppIcon name="sliders" :size="14" />
          编辑
        </button>
        <button
          v-if="isCandidate && shownText"
          class="btn xs"
          @click="emit('confirm', shownText)"
        >采纳</button>
      </div>
    </template>

    <template v-else>
      <textarea v-model="draft" rows="3" placeholder="写点配文…" @click.stop></textarea>
      <div class="row edit-actions">
        <button class="btn sm" @click="save">保存</button>
        <button class="btn sm ghost" @click="editing = false">取消</button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.caption {
  position: absolute;
  left: 12px;
  right: 80px;
  bottom: calc(16px + var(--safe-bottom));
  z-index: 3;
  padding: 12px 14px;
  border-radius: 16px;
  background: rgba(16, 16, 21, 0.55);
  border: 1px solid rgba(255, 255, 255, 0.09);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  color: #fff;
}
.author { display: flex; align-items: center; gap: 9px; margin-bottom: 8px; }
.avatar {
  width: 30px; height: 30px; flex: none;
  display: grid; place-items: center;
  border-radius: 50%;
  background: linear-gradient(135deg, var(--accent), #ff7a3d);
  color: #fff; font-size: 13px; font-weight: 800;
}
.author-meta { display: flex; flex-direction: column; min-width: 0; }
.name {
  font-size: 13px; font-weight: 650; color: #f2f2f5;
  max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.role { font-size: 10.5px; color: rgba(255, 255, 255, 0.5); margin-top: 1px; }
.text {
  margin: 0; font-size: 14px; line-height: 1.6; color: #f5f5f7;
  white-space: pre-wrap; word-break: break-word;
}
.clamped { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.chip {
  padding: 3px 8px; border-radius: 999px;
  background: rgba(255, 255, 255, 0.1);
  font-size: 11px; color: #ffb3c2;
}
.controls { display: flex; align-items: center; gap: 12px; margin-top: 9px; flex-wrap: wrap; }
.link {
  display: inline-flex; align-items: center; gap: 4px;
  border: none; background: none; padding: 0;
  color: rgba(255, 255, 255, 0.62); font-size: 12px;
}
.link:active { color: #fff; }
textarea { width: 100%; background: rgba(0, 0, 0, 0.5); }
.edit-actions { margin-top: 8px; }
@media (min-width: 720px) {
  .caption { right: 96px; max-width: 520px; }
}
</style>
