<script setup>
import { computed, ref, watch } from 'vue'
import { useToast } from '@/composables/useToast'
import { useDialogFocus } from '@/composables/useDialogFocus'
import { useCriticalTask } from '@/composables/useCriticalTask'
import AppIcon from '@/components/AppIcon.vue'
import { formatBytes, formatDuration } from '../media/videoMedia'
import { TRANSCODE_PRESETS, transcodeSupport } from '../services/videoTranscode'
import { useVideoStore } from '../stores/video'
import VideoIcon from './VideoIcon.vue'

const props = defineProps({
  open: { type: Boolean, default: false },
  video: { type: Object, default: null },
})
const emit = defineEmits(['close', 'done'])

const store = useVideoStore()
const { show } = useToast()
const sheetRef = ref(null)
// 默认原分辨率高码率档：导入的原片本就不自动压缩，压缩时优先保清晰度
const preset = ref('original')
const busy = ref(false)
const progress = ref(0)
let cancelRequested = false

const support = computed(() => transcodeSupport())
const selected = computed(
  () =>
    TRANSCODE_PRESETS.find((p) => p.key === preset.value) ||
    TRANSCODE_PRESETS[TRANSCODE_PRESETS.length - 1],
)

useDialogFocus(sheetRef, {
  active: () => props.open,
  onClose: () => {
    if (!busy.value) emit('close')
  },
})
useCriticalTask('video-transcode', () => busy.value)

watch(
  () => props.open,
  (value) => {
    if (!value) return
    busy.value = false
    progress.value = 0
    cancelRequested = false
  },
)

async function start() {
  if (!props.video || busy.value) return
  if (!support.value.ok) {
    show(support.value.reason)
    return
  }
  busy.value = true
  progress.value = 0
  cancelRequested = false
  try {
    const res = await store.compressVideo(props.video.id, {
      maxEdge: selected.value.maxEdge,
      onProgress: (p) => {
        progress.value = Math.min(100, Math.round(Number(p?.percent) || 0))
      },
      shouldCancel: () => cancelRequested,
    })
    if (res?.cancelled) {
      show('已取消压缩')
      return
    }
    if (!res?.compressed) {
      show(`压缩后体积未减小（${formatBytes(res?.after || 0)}），已保留原视频`)
      return
    }
    show(`压缩完成：${formatBytes(res.before)} → ${formatBytes(res.after)}`)
    emit('done', res)
    emit('close')
  } catch (e) {
    show(e instanceof Error ? e.message : '压缩失败')
  } finally {
    busy.value = false
  }
}

function cancel() {
  if (!busy.value) return
  cancelRequested = true
  show('正在停止压缩…')
}
</script>

<template>
  <div v-if="open" class="sheet-mask" @click.self="!busy && emit('close')">
    <div
      ref="sheetRef"
      class="sheet compress-sheet"
      role="dialog"
      aria-modal="true"
      aria-labelledby="video-compress-title"
      tabindex="-1"
    >
      <div class="sheet-grabber"></div>
      <div class="sheet-head">
        <span id="video-compress-title" class="sheet-title">压缩视频</span>
        <button class="sheet-close" type="button" aria-label="关闭" :disabled="busy" @click="emit('close')">
          <AppIcon name="close" :size="16" />
        </button>
      </div>

      <p class="muted small compress-tip">
        原片直出播放最清晰；压缩为有损重编码，仅在需要减小占用时使用。在浏览器内重编码为 WebM（VP9/VP8 + Opus），保留封面；耗时约等于视频时长，期间请保持页面在前台并暂停播放。
      </p>

      <div v-if="video" class="size-line">
        当前 <b>{{ formatBytes(video.size) }}</b> · {{ video.width }}×{{ video.height }} ·
        {{ formatDuration(video.durationMs) }}
      </div>

      <div v-if="!support.ok" class="warn-box">{{ support.reason }}，暂不支持浏览器内压缩。</div>
      <template v-else>
        <div class="sheet-label" style="margin-top: 12px">目标清晰度</div>
        <div class="chips">
          <button
            v-for="p in TRANSCODE_PRESETS"
            :key="p.key"
            class="chip"
            :class="{ on: preset === p.key }"
            type="button"
            :disabled="busy"
            @click="preset = p.key"
          >
            {{ p.label }} · {{ p.hint }}
          </button>
        </div>
        <p class="muted small compress-note">
          按长边不超过 {{ selected.maxEdge }}px 等比输出（不放大），目标视频码率约 2Mbps～32Mbps、音频 256kbps，高质量平滑采样并跟随原片帧率采集；仅当压缩成功且体积变小时替换原视频，否则保留原视频。
        </p>
      </template>

      <div v-if="busy" class="compress-progress">
        <div class="spread">
          <b>正在压缩… {{ progress }}%</b>
          <button class="link-btn" type="button" @click="cancel">停止</button>
        </div>
        <div class="cp-bar"><i :style="{ width: progress + '%' }"></i></div>
      </div>

      <div class="sheet-actions">
        <button class="btn ghost" type="button" :disabled="busy" @click="emit('close')">取消</button>
        <button class="btn" type="button" :disabled="busy || !support.ok || !video" @click="start">
          <VideoIcon name="compress" :size="15" />
          开始压缩
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.compress-tip { margin: 0 0 10px; }
.size-line {
  padding: 9px 11px;
  border-radius: 11px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  font-size: 12.5px;
  color: var(--text-2);
}
.size-line b { color: var(--text); font-variant-numeric: tabular-nums; }
.warn-box {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 11px;
  background: rgba(255, 176, 32, 0.1);
  border: 1px solid rgba(255, 176, 32, 0.32);
  color: #ffcf7a;
  font-size: 12px;
  line-height: 1.55;
}
.compress-note { margin: 10px 0 0; }
.compress-progress {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  font-size: 12.5px;
}
.cp-bar {
  height: 5px;
  border-radius: 999px;
  background: var(--surface-3);
  overflow: hidden;
  margin-top: 9px;
}
.cp-bar i {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--accent), var(--accent-2));
  transition: width 0.2s ease;
}
.small { font-size: 12px; }
.sheet-actions { display: flex; gap: 8px; margin-top: 16px; }
.sheet-actions .btn { flex: 1; }
.chip:disabled { opacity: 0.55; }
</style>
