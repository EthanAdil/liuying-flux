<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'

const HEART =
  'M12 20.2c-.3 0-.6-.1-.8-.3C6.7 15.7 3.6 12.9 3.6 9.4 3.6 6.9 5.5 5 8 5c1.6 0 3 .8 4 2 1-1.2 2.4-2 4-2 2.5 0 4.4 1.9 4.4 4.4 0 3.5-3.1 6.3-7.6 10.5-.2.2-.5.3-.8.3Z'
const COLORS = ['#ff2d55', '#ff5c7c', '#ff8fa3', '#ffb020', '#ffd166', '#ff4d6d']
const PARTICLE_COUNT = 12
let uid = 0

const props = defineProps({
  active: { type: [Boolean, Number], default: false },
  size: { type: [Number, String], default: 20 },
  stroke: { type: [Number, String], default: 1.8 },
})
const emit = defineEmits(['toggle'])

const gradId = `lh-grad-${++uid}`
const isOn = computed(() => !!props.active)
const phase = ref('idle') // idle | liking | unliking
const animKey = ref(0)
const fxKey = ref(0)
const particles = ref([])
let phaseTimer = 0

function makeParticles() {
  const out = []
  for (let i = 0; i < PARTICLE_COUNT; i++) {
    const angle = (Math.PI * 2 * i) / PARTICLE_COUNT + (Math.random() - 0.5) * 0.55
    const dist = 24 + Math.random() * 26
    out.push({
      id: i,
      heart: i % 3 === 0,
      style: {
        '--dx': `${(Math.cos(angle) * dist).toFixed(1)}px`,
        '--dy': `${(Math.sin(angle) * dist - 5).toFixed(1)}px`,
        '--s': (0.55 + Math.random() * 0.85).toFixed(2),
        '--rot': `${Math.round((Math.random() - 0.5) * 140)}deg`,
        '--c': COLORS[i % COLORS.length],
        '--delay': `${Math.round(Math.random() * 45)}ms`,
      },
    })
  }
  return out
}

function onClick(e) {
  // 立即播放动效，不等待异步存储结果，保证点击反馈延迟 < 100ms
  const next = !isOn.value
  animKey.value++
  fxKey.value++
  window.clearTimeout(phaseTimer)
  if (next) {
    phase.value = 'liking'
    particles.value = makeParticles()
    phaseTimer = window.setTimeout(() => {
      phase.value = 'idle'
      particles.value = []
    }, 720)
  } else {
    phase.value = 'unliking'
    particles.value = []
    phaseTimer = window.setTimeout(() => {
      phase.value = 'idle'
    }, 320)
  }
  emit('toggle', e)
}

onBeforeUnmount(() => window.clearTimeout(phaseTimer))
</script>

<template>
  <button
    type="button"
    class="like-btn"
    :class="{
      'is-on': isOn,
      'is-liking': phase === 'liking',
      'is-unliking': phase === 'unliking',
    }"
    :aria-pressed="isOn"
    @click.stop="onClick"
  >
    <span :key="animKey" class="like-inner">
      <svg class="like-svg" :width="size" :height="size" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <defs>
          <linearGradient :id="gradId" x1="4.2" y1="4.4" x2="19.8" y2="20" gradientUnits="userSpaceOnUse">
            <stop offset="0" stop-color="#ff9bb0" />
            <stop offset="0.48" stop-color="#ff4d6d" />
            <stop offset="1" stop-color="#ff1f4b" />
          </linearGradient>
        </defs>
        <path
          class="like-outline"
          :d="HEART"
          stroke="currentColor"
          :stroke-width="stroke"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <path class="like-fill" :d="HEART" :fill="`url(#${gradId})`" />
      </svg>
    </span>

    <span v-if="fxKey" :key="'fx-' + fxKey" class="like-fx" aria-hidden="true">
      <i class="like-glow"></i>
      <i class="like-ring"></i>
      <i
        v-for="p in particles"
        :key="p.id"
        class="like-particle"
        :class="{ 'is-heart': p.heart }"
        :style="p.style"
      ></i>
    </span>

    <slot />
  </button>
</template>

<style scoped>
.like-btn {
  position: relative;
  -webkit-tap-highlight-color: transparent;
}
.like-inner {
  display: inline-grid;
  place-items: center;
  line-height: 0;
}
.like-svg {
  display: block;
  overflow: visible;
  transform-origin: center;
}
.like-outline {
  opacity: 1;
  transition: opacity 0.18s ease;
}
.like-fill {
  opacity: 0;
  transform: scale(0.4);
  transform-box: fill-box;
  transform-origin: center;
  transition: opacity 0.2s ease, transform 0.24s cubic-bezier(0.22, 1.2, 0.36, 1);
}
.like-btn.is-on .like-outline { opacity: 0; }
.like-btn.is-on .like-fill { opacity: 1; transform: scale(1); }

/* 点赞：先收缩蓄力再弹性放大，填充色由粉到红渐变点亮 */
.like-btn.is-liking .like-svg { animation: like-pop 620ms cubic-bezier(0.22, 1.12, 0.36, 1) both; }
.like-btn.is-liking .like-outline { animation: like-outline-out 150ms ease both; }
.like-btn.is-liking .like-fill { animation: like-fill-in 460ms cubic-bezier(0.22, 1.2, 0.36, 1) both; }
.like-btn.is-unliking .like-svg { animation: like-unpop 300ms ease both; }

@keyframes like-pop {
  0% { transform: scale(1); }
  14% { transform: scale(0.72); }
  38% { transform: scale(1.34); }
  58% { transform: scale(0.9); }
  76% { transform: scale(1.1); }
  100% { transform: scale(1); }
}
@keyframes like-unpop {
  0% { transform: scale(1); }
  35% { transform: scale(0.8); }
  100% { transform: scale(1); }
}
@keyframes like-outline-out {
  from { opacity: 1; }
  to { opacity: 0; }
}
@keyframes like-fill-in {
  0% { opacity: 0; transform: scale(0.3); }
  45% { opacity: 1; transform: scale(1.22); }
  70% { transform: scale(0.94); }
  100% { opacity: 1; transform: scale(1); }
}

/* 光晕、扩散环与飞溅粒子：全部基于 transform / opacity，走合成层保证流畅 */
.like-fx {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 0;
  height: 0;
  z-index: 2;
  pointer-events: none;
}
.like-glow {
  position: absolute;
  left: 0;
  top: 0;
  width: 62px;
  height: 62px;
  margin: -31px 0 0 -31px;
  border-radius: 50%;
  background: radial-gradient(circle, rgba(255, 77, 109, 0.62) 0%, rgba(255, 45, 85, 0.26) 44%, transparent 70%);
  animation: like-glow 560ms ease-out forwards;
  will-change: transform, opacity;
}
.like-ring {
  position: absolute;
  left: 0;
  top: 0;
  width: 26px;
  height: 26px;
  margin: -13px 0 0 -13px;
  border-radius: 50%;
  border: 1.5px solid rgba(255, 93, 124, 0.85);
  animation: like-ring 520ms cubic-bezier(0.2, 0.7, 0.3, 1) forwards;
  will-change: transform, opacity;
}
@keyframes like-glow {
  0% { transform: scale(0.2); opacity: 0.9; }
  100% { transform: scale(1.5); opacity: 0; }
}
@keyframes like-ring {
  0% { transform: scale(0.35); opacity: 0.9; }
  100% { transform: scale(2.1); opacity: 0; }
}

.like-particle {
  position: absolute;
  left: 0;
  top: 0;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--c);
  opacity: 0;
  animation: like-fly 620ms cubic-bezier(0.16, 0.84, 0.3, 1) var(--delay, 0ms) forwards;
  will-change: transform, opacity;
}
.like-particle.is-heart {
  width: 9px;
  height: 9px;
  border-radius: 0;
  -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M12 20.2c-.3 0-.6-.1-.8-.3C6.7 15.7 3.6 12.9 3.6 9.4 3.6 6.9 5.5 5 8 5c1.6 0 3 .8 4 2 1-1.2 2.4-2 4-2 2.5 0 4.4 1.9 4.4 4.4 0 3.5-3.1 6.3-7.6 10.5-.2.2-.5.3-.8.3Z' fill='%23000'/%3E%3C/svg%3E") center / contain no-repeat;
  mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M12 20.2c-.3 0-.6-.1-.8-.3C6.7 15.7 3.6 12.9 3.6 9.4 3.6 6.9 5.5 5 8 5c1.6 0 3 .8 4 2 1-1.2 2.4-2 4-2 2.5 0 4.4 1.9 4.4 4.4 0 3.5-3.1 6.3-7.6 10.5-.2.2-.5.3-.8.3Z' fill='%23000'/%3E%3C/svg%3E") center / contain no-repeat;
}
@keyframes like-fly {
  0% { opacity: 0; transform: translate(-50%, -50%) translate(0, 0) scale(0.25) rotate(0deg); }
  15% { opacity: 1; }
  60% { opacity: 1; }
  100% { opacity: 0; transform: translate(-50%, -50%) translate(var(--dx), var(--dy)) scale(var(--s)) rotate(var(--rot)); }
}

@media (prefers-reduced-motion: reduce) {
  .like-btn.is-liking .like-svg,
  .like-btn.is-liking .like-fill,
  .like-btn.is-unliking .like-svg { animation-duration: 1ms; }
  .like-fx { display: none; }
}
</style>
