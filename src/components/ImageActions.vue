<script setup>
import { ref, watch } from 'vue'

const props = defineProps({
  image: { type: Object, required: true },
  tagIds: { type: Array, required: true },
  allTags: { type: Array, required: true },
})
const emit = defineEmits(['toggleFav', 'setTags'])

const showTags = ref(false)
watch(() => props.image.id, () => (showTags.value = false))

function toggleTag(id) {
  const next = props.tagIds.includes(id)
    ? props.tagIds.filter((t) => t !== id)
    : [...props.tagIds, id]
  emit('setTags', next)
}
</script>

<template>
  <div class="actions">
    <button class="act" :class="{ on: image.isFavorite }" @click.stop="emit('toggleFav')">
      <span class="ico">♥</span>
      <span class="lbl">喜欢</span>
    </button>
    <button class="act" @click.stop="showTags = !showTags">
      <span class="ico">#</span>
      <span class="lbl">标签</span>
    </button>

    <transition name="fade">
      <div v-if="showTags" class="tag-panel" @click.stop>
        <div class="tag-title">选择标签</div>
        <div class="chips">
          <button
            v-for="t in allTags"
            :key="t.id"
            class="chip"
            :class="{ on: tagIds.includes(t.id) }"
            @click="toggleTag(t.id)"
          >
            {{ t.name }}
          </button>
        </div>
        <div v-if="!allTags.length" class="muted">还没有标签，去「标签」页创建</div>
      </div>
    </transition>
  </div>
</template>

<style scoped>
.actions { position: absolute; right: 12px; bottom: 90px; z-index: 4; display: flex; flex-direction: column; gap: 16px; }
.act {
  width: 52px; border: none; background: rgba(255,255,255,.12); backdrop-filter: blur(6px);
  border-radius: 14px; padding: 8px 0; display: flex; flex-direction: column; align-items: center; gap: 2px;
}
.act.on .ico { color: #ff3b5c; }
.ico { font-size: 22px; }
.lbl { font-size: 10px; opacity: .85; }
.tag-panel {
  position: absolute; right: 60px; bottom: 0; width: min(280px, 70vw);
  background: rgba(24,24,28,.98); border-radius: 14px; padding: 12px; max-height: 50vh; overflow-y: auto;
}
.tag-title { font-size: 12px; color: #aaa; margin-bottom: 8px; }
.fade-enter-active, .fade-leave-active { transition: opacity .15s; }
.fade-enter-from, .fade-leave-to { opacity: 0; }
</style>
