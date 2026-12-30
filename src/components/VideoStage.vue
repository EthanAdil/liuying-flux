<script setup>
import { computed } from 'vue'
import { useVerticalSwipe } from '@/composables/useVerticalSwipe'
import VideoPlayer from '@/video/components/VideoPlayer.vue'
import { useVideoSound } from '@/video/composables/useVideoSound'
import { useVideoUrl } from '@/video/composables/useVideoUrl'

/**
 * 视频展示舞台（媒体舞台契约的视频适配器）：
 * - 静音自动起播、浮层控件随外层 chromeVisible 显隐
 * - 上下滑切图（与播放器内部左右拖动 seek 按方向锁定互斥）
 * - 失活/切走/卸载时由播放器暂停并释放对象 URL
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
const emit = defineEmits(['tap', 'double-tap', 'swipe', 'ended', 'progress', 'error'])

const videoPath = computed(() => props.media?.fileHandle || '')
const posterPath = computed(() => props.media?.posterPath || '')
const { url: videoUrl } = useVideoUrl(videoPath)
const { url: posterUrl } = useVideoUrl(posterPath)
const { muted, setMuted } = useVideoSound()

const swipe = useVerticalSwipe({
  threshold: 12,
  isEnabled: () => props.active && props.swipeEnabled,
})

function ignoredTarget(target) {
  return !!target?.closest?.('.vp-controls, button, input, a')
}

function onPointerDown(e) {
  if (e.pointerType === 'mouse' && e.button !== 0) return
  if (ignoredTarget(e.target)) return
  // 移动端必须阻止浏览器接管纵向手势，否则会触发 pointercancel 使切图无效
  if (e.cancelable) e.preventDefault()
  swipe.start(e)
}

function onPointerUp(e) {
  const res = swipe.end(e)
  if (res?.type === 'swipe') emit('swipe', res.dir)
}

function onPointerCancel() {
  swipe.cancel()
}
</script>

<template>
  <div
    class="video-stage"
    :class="switchDirection === 'prev' ? 'vswitch-prev' : 'vswitch-next'"
    @pointerdown="onPointerDown"
    @pointerup="onPointerUp"
    @pointercancel="onPointerCancel"
  >
    <VideoPlayer
      :src="videoUrl"
      :poster="posterUrl"
      :active="active"
      autoplay
      loop
      :muted="muted"
      :tap-delay="tapDelay"
      drag-seek
      tap-to-pause
      controlled
      :visible="chromeVisible"
      @update:muted="setMuted"
      @tap="emit('tap', $event)"
      @double-tap="emit('double-tap', $event)"
      @ended="emit('ended')"
      @progress="emit('progress', $event)"
      @error="emit('error', $event)"
    />
  </div>
</template>

<style scoped>
.video-stage {
  position: absolute;
  inset: 0;
  background: #000;
  touch-action: none;
  -webkit-user-select: none;
  user-select: none;
}
/* 混合流中视频控制条位于配文浮层上方、右侧避让操作列，底部让出悬浮导航 */
.video-stage :deep(.vp-controls) {
  left: 10px;
  right: 64px;
  bottom: calc(var(--content-bottom) + 76px);
  padding: 10px 12px 8px;
  border-radius: 14px;
  background: rgba(14, 14, 20, 0.6);
  backdrop-filter: blur(16px) saturate(1.35);
  -webkit-backdrop-filter: blur(16px) saturate(1.35);
  border: 1px solid var(--glass-border);
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.32), inset 0 1px 0 rgba(255, 255, 255, 0.08);
}
.vswitch-next { animation: vstage-next 0.26s cubic-bezier(0.22, 1, 0.36, 1); }
.vswitch-prev { animation: vstage-prev 0.26s cubic-bezier(0.22, 1, 0.36, 1); }
@keyframes vstage-next {
  from { opacity: 0.35; transform: translateY(14px) scale(0.99); }
  to { opacity: 1; transform: none; }
}
@keyframes vstage-prev {
  from { opacity: 0.35; transform: translateY(-14px) scale(0.99); }
  to { opacity: 1; transform: none; }
}
@media (prefers-reduced-motion: reduce) {
  .vswitch-next, .vswitch-prev { animation: none; }
}
</style>
