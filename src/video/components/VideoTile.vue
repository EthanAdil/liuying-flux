<script setup>
import { computed, onBeforeUnmount, onMounted, ref, toRef } from 'vue'
import { useVideoUrl } from '../composables/useVideoUrl'
import { formatDuration } from '../media/videoMedia'
import AppIcon from '@/components/AppIcon.vue'
import VideoIcon from './VideoIcon.vue'

const props = defineProps({
  video: { type: Object, required: true },
})

// 仅当瓦片接近视口时才读取封面，离屏释放对象 URL，避免视频很多时全量预取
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

const posterPath = computed(() => (visible.value ? props.video.posterPath || '' : ''))
const revision = toRef(props.video, 'posterPath')
const { url: posterUrl } = useVideoUrl(posterPath, revision)
const title = computed(() => props.video.caption || props.video.originalName || '视频')
const durationText = computed(() => formatDuration(props.video.durationMs || 0))
</script>

<template>
  <div ref="tile" class="video-tile">
    <img v-if="posterUrl" class="vt-poster" :src="posterUrl" :alt="title" loading="lazy" draggable="false" />
    <div v-else class="vt-placeholder" aria-hidden="true">
      <VideoIcon name="videoPlus" :size="26" />
      <span>暂无封面</span>
    </div>

    <div class="vt-shade" aria-hidden="true"></div>

    <span v-if="video.isDuplicate" class="vt-badge-dedup">重复导入</span>
    <span v-if="video.isFavorite" class="vt-fav" aria-label="已收藏">
      <AppIcon name="heartFill" :size="12" />
    </span>

    <span class="vt-play" aria-hidden="true"><VideoIcon name="play" :size="12" /></span>
    <span class="vt-duration">{{ durationText }}</span>
  </div>
</template>

<style scoped>
.video-tile {
  position: relative;
  aspect-ratio: 3 / 4;
  border-radius: 10px;
  overflow: hidden;
  background: var(--surface-2);
  transition: transform 0.16s ease, box-shadow 0.16s ease;
}
.video-tile:active { transform: scale(0.97); }
.vt-poster {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.vt-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--text-3);
  font-size: 11px;
  background: linear-gradient(160deg, #1c1c24, #121217);
}
.vt-shade {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0.2) 0%, transparent 30%, transparent 66%, rgba(0, 0, 0, 0.5) 100%);
}
.vt-badge-dedup {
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
.vt-fav {
  position: absolute;
  right: 6px;
  top: 6px;
  z-index: 1;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.45);
  color: var(--accent);
  backdrop-filter: blur(6px);
}
.vt-play {
  position: absolute;
  left: 7px;
  bottom: 7px;
  z-index: 1;
  width: 26px;
  height: 26px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: rgba(12, 12, 18, 0.68);
  border: 1px solid rgba(255, 255, 255, 0.2);
  color: #fff;
  pointer-events: none;
}
.vt-duration {
  position: absolute;
  right: 7px;
  bottom: 7px;
  z-index: 1;
  padding: 2px 6px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.62);
  color: #fff;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  line-height: 1.45;
  pointer-events: none;
}
</style>
