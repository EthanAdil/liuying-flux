<script setup>
import { computed, toRef } from 'vue'
import { useImageUrl } from '@/composables/useImageUrl'

const props = defineProps({ image: { type: Object, required: true } })
const path = toRef(props.image, 'thumbSmall')
const { url } = useImageUrl(path)
const label = computed(() => props.image.caption || props.image.originalName)
</script>

<template>
  <div class="tile">
    <img v-if="url" :src="url" :alt="label" loading="lazy" />
    <div class="tile-ph" v-else></div>
    <div v-if="image.captionStatus === 'candidate'" class="badge">待配文</div>
    <div v-if="image.isFavorite" class="fav">♥</div>
  </div>
</template>

<style scoped>
.tile { position: relative; aspect-ratio: 3 / 4; background: #1a1a1f; border-radius: 10px; overflow: hidden; }
.tile img { width: 100%; height: 100%; object-fit: cover; display: block; }
.tile-ph { width: 100%; height: 100%; }
.badge {
  position: absolute; left: 6px; bottom: 6px; font-size: 10px;
  background: rgba(255, 59, 92, 0.9); color: #fff; padding: 2px 6px; border-radius: 6px;
}
.fav { position: absolute; right: 6px; top: 6px; color: #ff3b5c; font-size: 16px; text-shadow: 0 1px 3px #000; }
</style>
