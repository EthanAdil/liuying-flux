<script setup>
import { computed } from 'vue'
import { mediaOf } from '@/services/media/registry'
import ImageStage from '@/components/ImageStage.vue'
import VideoStage from '@/components/VideoStage.vue'

/**
 * 混合媒体展示舞台：按媒体注册表描述符的 renderer 字段解析渲染器适配器。
 * 图片沿用 ImageStage（原 ZoomableImage），视频使用 VideoStage（静音自动起播 + 手势互斥）。
 */
const props = defineProps({
  media: { type: Object, required: true },
  active: { type: Boolean, default: true },
  resetKey: { type: [String, Number], default: '' },
  switchDirection: { type: String, default: 'next' },
  swipeEnabled: { type: Boolean, default: true },
  tapDelay: { type: Number, default: 260 },
  chromeVisible: { type: Boolean, default: true },
})
const emit = defineEmits(['tap', 'double-tap', 'swipe', 'zoom', 'ended', 'progress', 'error'])

const STAGES = { ImageStage, VideoStage }

const renderer = computed(() => {
  const descriptor = mediaOf(props.media)
  if (descriptor?.renderer) return descriptor.renderer
  return props.media?.mediaType === 'video' ? 'VideoStage' : 'ImageStage'
})
const stage = computed(() => STAGES[renderer.value] || ImageStage)
// 视频按媒体与切图序号重挂载，确保切走即暂停并释放旧源；图片保持同一实例平滑切换
const stageKey = computed(() =>
  props.media?.mediaType === 'video' ? `${props.media.id}-${props.resetKey}` : 'image-stage',
)
const stageProps = computed(() => ({
  media: props.media,
  active: props.active,
  resetKey: props.resetKey,
  switchDirection: props.switchDirection,
  swipeEnabled: props.swipeEnabled,
  tapDelay: props.tapDelay,
  chromeVisible: props.chromeVisible,
}))
</script>

<template>
  <component
    :is="stage"
    :key="stageKey"
    v-bind="stageProps"
    @tap="emit('tap', $event)"
    @double-tap="emit('double-tap', $event)"
    @swipe="emit('swipe', $event)"
    @zoom="emit('zoom', $event)"
    @ended="emit('ended', $event)"
    @progress="emit('progress', $event)"
    @error="emit('error', $event)"
  />
</template>
