<script setup>
import { computed, ref, watch } from 'vue'

const props = defineProps({ image: { type: Object, required: true } })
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
      <span class="avatar">@</span>
      <span class="name">{{ image.originalName }}</span>
    </div>

    <template v-if="editing">
      <textarea v-model="draft" rows="3" placeholder="写点配文…" @click.stop></textarea>
      <div class="row" style="margin-top: 8px">
        <button class="btn sm" @click="save">保存</button>
        <button class="btn sm ghost" @click="editing = false">取消</button>
      </div>
    </template>
    <template v-else>
      <p class="text" :class="{ clamped: !expanded && shownText.length > 60 }">
        {{ shownText || '还没有配文，点右下角 ✎ 添加' }}
      </p>
      <div class="controls">
        <span v-if="isCandidate" class="suggest">候选配文 · 待确认</span>
        <button v-if="shownText.length > 60" class="link" @click="expanded = !expanded">
          {{ expanded ? '收起' : '更多' }}
        </button>
        <button class="link" @click="startEdit">✎ 编辑</button>
        <button v-if="isCandidate && shownText" class="btn sm" @click="emit('confirm', shownText)">
          采纳
        </button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.caption {
  position: absolute;
  left: 0;
  right: 64px;
  bottom: 0;
  padding: 16px 16px 22px;
  z-index: 3;
  color: #fff;
}
.author { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.avatar {
  width: 28px; height: 28px; border-radius: 50%;
  background: rgba(255,255,255,.2); display: grid; place-items: center; font-weight: 700;
}
.name { font-size: 13px; font-weight: 600; opacity: .92; max-width: 70%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.text { margin: 0; font-size: 14px; line-height: 1.55; white-space: pre-wrap; }
.clamped { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.controls { display: flex; gap: 10px; align-items: center; margin-top: 8px; flex-wrap: wrap; }
.link { background: none; border: none; color: #9ad; font-size: 12px; padding: 0; }
.suggest { font-size: 11px; background: rgba(255,59,92,.85); padding: 2px 8px; border-radius: 6px; }
textarea { width: 100%; resize: vertical; background: rgba(0,0,0,.6); }
</style>
