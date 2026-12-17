<script setup>
import { ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'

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
      <span class="ico"><AppIcon :name="image.isFavorite ? 'heartFill' : 'heart'" :size="24" /></span>
      <span class="lbl">{{ image.isFavorite ? '已喜欢' : '喜欢' }}</span>
    </button>
    <button class="act" :class="{ on: showTags }" @click.stop="showTags = !showTags">
      <span class="ico"><AppIcon name="tag" :size="22" /></span>
      <span class="lbl">标签</span>
    </button>

    <Transition name="fade">
      <div v-if="showTags" class="tag-panel" @click.stop>
        <div class="tag-head">
          <span>选择标签</span>
          <button class="close" @click="showTags = false"><AppIcon name="close" :size="15" /></button>
        </div>
        <div class="chips" v-if="allTags.length">
          <button
            v-for="t in allTags"
            :key="t.id"
            class="chip"
            :class="{ on: tagIds.includes(t.id) }"
            @click="toggleTag(t.id)"
          >
            # {{ t.name }}
          </button>
        </div>
        <p v-else class="muted">还没有标签，去「标签」页创建</p>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.actions {
  position: absolute;
  right: 12px;
  bottom: calc(96px + var(--safe-bottom));
  z-index: 4;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.act {
  width: 52px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  padding: 8px 0;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 16px;
  background: rgba(20, 20, 26, 0.5);
  color: #fff;
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  transition: transform 0.14s ease, background 0.15s ease;
}
.act:active { transform: scale(0.94); background: rgba(40, 40, 50, 0.7); }
.act.on .ico { color: var(--accent); }
.ico { display: inline-flex; }
.lbl { font-size: 10px; opacity: 0.82; }

.tag-panel {
  position: absolute;
  right: 62px;
  bottom: 0;
  width: min(290px, 70vw);
  max-height: 50vh;
  overflow-y: auto;
  padding: 12px;
  border-radius: 16px;
  background: rgba(18, 18, 24, 0.96);
  border: 1px solid var(--line-strong);
  box-shadow: var(--shadow-lg);
}
.tag-head {
  display: flex; align-items: center; justify-content: space-between;
  font-size: 12.5px; color: var(--text-2); margin-bottom: 10px;
}
.tag-head .close {
  width: 24px; height: 24px; display: grid; place-items: center;
  border: none; border-radius: 50%; background: var(--surface-2); color: var(--text-2);
}
.chip { background: rgba(255, 255, 255, 0.08); }
.chip.on { background: var(--accent-soft); border-color: rgba(255, 45, 85, 0.45); color: #ff8299; }
.muted { margin: 0; font-size: 12px; }
.fade-enter-active, .fade-leave-active { transition: opacity 0.16s ease, transform 0.16s ease; }
.fade-enter-from, .fade-leave-to { opacity: 0; transform: translateY(6px); }
</style>
