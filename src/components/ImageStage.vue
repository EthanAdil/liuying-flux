<script setup>
import { computed } from 'vue'
import { useImageUrl } from '@/composables/useImageUrl'
import ZoomableImage from '@/components/ZoomableImage.vue'

/**
 * 图片展示舞台（媒体舞台契约的图片适配器）：
 * 完整复用原有原图直出 + 缩放/平移/切图手势与虚化背景，行为与改造前一致。
 */
const props = defineProps({
  media: { type: Object, required: true },
  active: { type: Boolean, default: true },
  resetKey: { type: [String, Number], default: '' },
  switchDirection: { type: String, default: 'next' },
  swipeEnabled: { type: Boolean, default: true },
  tapDelay: { type: Number, default: 260 },
})
const emit = defineEmits(['tap', 'double-tap', 'swipe', 'zoom'])

const activePath = computed(
  () => props.media?.fileHandle || props.media?.thumbMedium || '',
)
const blurPath = computed(
  () => props.media?.thumbMedium || props.media?.fileHandle || '',
)
const { url } = useImageUrl(activePath)
const { url: blurUrl } = useImageUrl(blurPath)
const aspect = computed(() =>
  props.media?.width && props.media?.height ? props.media.width / props.media.height : 0,
)
const alt = computed(() => props.media?.caption || props.media?.originalName || '')
</script>

<template>
  <img v-if="blurUrl" :src="blurUrl" class="photo-blur" alt="" aria-hidden="true" draggable="false" />
  <ZoomableImage
    v-if="url"
    :src="url"
    :alt="alt"
    :aspect="aspect"
    :reset-key="resetKey"
    :switch-direction="switchDirection"
    :swipe-enabled="swipeEnabled"
    double-tap-action="like"
    :tap-delay="tapDelay"
    @tap="emit('tap', $event)"
    @double-tap="emit('double-tap', $event)"
    @swipe="emit('swipe', $event)"
    @zoom="emit('zoom', $event)"
  />
</template>

<style scoped>
.photo-blur {
  position: absolute;
  inset: -24px;
  width: calc(100% + 48px);
  height: calc(100% + 48px);
  object-fit: cover;
  filter: blur(28px) brightness(0.42) saturate(1.15);
  transform: scale(1.04);
  opacity: 0.9;
  pointer-events: none;
}
</style>
