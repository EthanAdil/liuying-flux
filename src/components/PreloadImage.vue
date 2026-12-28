<script setup>
import { onBeforeUnmount, ref, watch } from 'vue'
import { useImageUrl } from '@/composables/useImageUrl'

/**
 * 隐藏预加载：提前从 OPFS 读出并解码相邻图片，切图时无白屏。
 * 模块级队列限制并发读取/解码数量，避免低端机同时解码多张大图造成内存峰值。
 */
const props = defineProps({ path: { type: String, default: '' } })

const MAX_CONCURRENT = 2
const queue = []
let running = 0

function pump() {
  while (running < MAX_CONCURRENT && queue.length) {
    const job = queue.shift()
    if (job.cancelled || job.done) continue
    running++
    job.run()
  }
}

const activePath = ref('')
let pendingJob = null
let currentJob = null
let slotTimer = 0

function releaseCurrent() {
  if (!currentJob) return
  const job = currentJob
  currentJob = null
  if (slotTimer) {
    clearTimeout(slotTimer)
    slotTimer = 0
  }
  if (!job.done) {
    job.done = true
    running = Math.max(0, running - 1)
    pump()
  }
}

function cancelPending() {
  if (!pendingJob) return
  pendingJob.cancelled = true
  const idx = queue.indexOf(pendingJob)
  if (idx >= 0) queue.splice(idx, 1)
  pendingJob = null
}

function request(path) {
  cancelPending()
  releaseCurrent()
  if (!path) {
    activePath.value = ''
    return
  }
  const job = {
    cancelled: false,
    done: false,
    run: () => {
      if (job.cancelled) {
        job.done = true
        running = Math.max(0, running - 1)
        pump()
        return
      }
      currentJob = job
      activePath.value = path
      // 图片异常/被缓存命中未触发 load 时也要释放槽位
      slotTimer = setTimeout(() => {
        if (currentJob === job) releaseCurrent()
      }, 4000)
    },
  }
  pendingJob = job
  queue.push(job)
  pump()
}

watch(
  () => props.path,
  (p) => request(p || ''),
  { immediate: true },
)

const { url } = useImageUrl(activePath)
function onDone() {
  releaseCurrent()
}

onBeforeUnmount(() => {
  cancelPending()
  releaseCurrent()
  activePath.value = ''
})
</script>

<template>
  <img
    v-if="url"
    :src="url"
    alt=""
    class="preload"
    aria-hidden="true"
    decoding="async"
    @load="onDone"
    @error="onDone"
  />
</template>

<style scoped>
.preload { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
</style>
