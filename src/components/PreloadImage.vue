<script setup>
import { toRef } from 'vue'
import { useImageUrl } from '@/composables/useImageUrl'

const props = defineProps({ path: { type: String, default: '' } })
const { url } = useImageUrl(toRef(props, 'path'))
</script>

<template>
  <!-- 隐藏预加载：提前从 OPFS 读出并解码下一张，切图时无白屏 -->
  <img v-if="url" :src="url" alt="" class="preload" aria-hidden="true" />
</template>

<style scoped>
.preload { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
</style>
