<script setup>
import { computed, onBeforeUnmount, onMounted, ref, toRef } from 'vue'
import { useImageUrl } from '@/composables/useImageUrl'
import AppIcon from '@/components/AppIcon.vue'

const props = defineProps({
  image: { type: Object, required: true },
  selectable: { type: Boolean, default: false },
  selected: { type: Boolean, default: false },
  playable: { type: Boolean, default: false },
})
const emit = defineEmits(['play', 'manage'])

// 仅当瓦片进入视口附近时才读取 OPFS / 创建对象 URL，离屏后释放，避免千张图全量预取
const tile = ref(null)
const visible = ref(false)
let observer = null

onMounted(() => {
  if (typeof IntersectionObserver === 'undefined') {
    visible.value = true
    return
  }
  observer = new IntersectionObserver(
    (entries) => {
      const entry = entries[0]
      if (entry) visible.value = entry.isIntersecting
    },
    { rootMargin: '400px 0px' },
  )
  if (tile.value) observer.observe(tile.value)
})
onBeforeUnmount(() => observer?.disconnect())

const path = computed(() => (visible.value ? props.image.thumbSmall : ''))
// 后台重生成旧图缩略图后版本号递增，触发重新读取最新文件
const revision = toRef(props.image, 'derivedVersion')
const { url } = useImageUrl(path, revision)
const label = computed(() => props.image.caption || props.image.originalName)
</script>

<template>
  <div ref="tile" class="tile" :class="{ selected }">
    <img v-if="url" :src="url" :alt="label" loading="lazy" draggable="false" />
    <div v-else class="tile-ph skeleton"></div>

    <div class="tile-shade"></div>

    <span v-if="image.isDuplicate" class="badge-dup">重复导入</span>
    <span v-if="image.captionStatus === 'candidate'" class="badge-dot">待配文</span>
    <span v-if="image.isFavorite" class="fav"><AppIcon name="heartFill" :size="13" /></span>

    <span v-if="selectable" class="pick" :class="{ on: selected }">
      <AppIcon v-if="selected" name="check" :size="13" :stroke="2.4" />
    </span>

    <div v-else-if="playable" class="tile-actions">
      <button
        class="tile-btn manage-btn"
        type="button"
        title="图片管理"
        aria-label="图片管理"
        @click.stop="emit('manage')"
      >
        <AppIcon name="sliders" :size="14" />
      </button>
      <button
        class="tile-btn play-btn"
        type="button"
        title="全屏展示"
        aria-label="从这里刷图"
        @click.stop="emit('play')"
      >
        <AppIcon name="play" :size="13" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.tile {
  position: relative;
  aspect-ratio: 3 / 4;
  border-radius: 10px;
  overflow: hidden;
  background: var(--surface-2);
  transition: transform 0.16s ease, box-shadow 0.16s ease;
}
.tile:active { transform: scale(0.97); }
.tile.selected { box-shadow: 0 0 0 2px var(--accent) inset; }
.tile img { width: 100%; height: 100%; object-fit: cover; display: block; }
.tile-ph { width: 100%; height: 100%; }
.tile-shade {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0.18) 0%, transparent 28%, transparent 70%, rgba(0, 0, 0, 0.24) 100%);
}
.badge-dot { position: absolute; left: 6px; bottom: 6px; }
.badge-dup {
  position: absolute;
  left: 6px;
  top: 6px;
  z-index: 1;
  padding: 2px 7px;
  border-radius: 6px;
  background: rgba(255, 176, 32, 0.92);
  color: #1c1200;
  font-size: 10px;
  font-weight: 650;
  line-height: 1.5;
  white-space: nowrap;
  pointer-events: none;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
}
.fav {
  position: absolute;
  right: 6px;
  top: 6px;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.45);
  color: var(--accent);
  backdrop-filter: blur(6px);
}
.pick {
  position: absolute;
  right: 6px;
  top: 6px;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 1.5px solid rgba(255, 255, 255, 0.7);
  background: rgba(0, 0, 0, 0.35);
  color: #fff;
  backdrop-filter: blur(4px);
}
.pick.on { background: var(--accent); border-color: var(--accent); }
.tile-actions {
  position: absolute;
  right: 6px;
  bottom: 6px;
  z-index: 2;
  display: flex;
  gap: 6px;
}
.tile-btn {
  width: 30px;
  height: 30px;
  padding: 0;
  display: grid;
  place-items: center;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: rgba(12, 12, 18, 0.72);
  color: #fff;
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  transition: transform 0.14s ease, background 0.15s ease;
}
.tile-btn:active { transform: scale(0.92); background: var(--accent); }
.play-btn .app-icon { margin-left: 1px; }
</style>
