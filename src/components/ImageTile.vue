<script setup>
import { computed, toRef } from 'vue'
import { useImageUrl } from '@/composables/useImageUrl'
import AppIcon from '@/components/AppIcon.vue'

const props = defineProps({
  image: { type: Object, required: true },
  selectable: { type: Boolean, default: false },
  selected: { type: Boolean, default: false },
})

const path = toRef(props.image, 'thumbSmall')
// 后台重生成旧图缩略图后版本号递增，触发重新读取最新文件
const revision = toRef(props.image, 'derivedVersion')
const { url } = useImageUrl(path, revision)
const label = computed(() => props.image.caption || props.image.originalName)
</script>

<template>
  <div class="tile" :class="{ selected }">
    <img v-if="url" :src="url" :alt="label" loading="lazy" draggable="false" />
    <div v-else class="tile-ph skeleton"></div>

    <div class="tile-shade"></div>

    <span v-if="image.captionStatus === 'candidate'" class="badge-dot">待配文</span>
    <span v-if="image.isFavorite" class="fav"><AppIcon name="heartFill" :size="13" /></span>

    <span v-if="selectable" class="pick" :class="{ on: selected }">
      <AppIcon v-if="selected" name="check" :size="13" :stroke="2.4" />
    </span>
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
</style>
