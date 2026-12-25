<script setup>
const HEART =
  'M12 20.2c-.3 0-.6-.1-.8-.3C6.7 15.7 3.6 12.9 3.6 9.4 3.6 6.9 5.5 5 8 5c1.6 0 3 .8 4 2 1-1.2 2.4-2 4-2 2.5 0 4.4 1.9 4.4 4.4 0 3.5-3.1 6.3-7.6 10.5-.2.2-.5.3-.8.3Z'
const COLORS = ['#ff2d55', '#ff5c7c', '#ff8fa3', '#ffb020', '#ffd166', '#ff4d6d']
const COUNT = 14
let uid = 0

const props = defineProps({
  x: { type: Number, required: true },
  y: { type: Number, required: true },
})

const gradId = `hb-grad-${++uid}`
const particles = Array.from({ length: COUNT }, (_, i) => {
  const angle = (Math.PI * 2 * i) / COUNT + (Math.random() - 0.5) * 0.55
  const dist = 54 + Math.random() * 46
  return {
    id: i,
    heart: i % 3 === 0,
    style: {
      '--dx': `${(Math.cos(angle) * dist).toFixed(1)}px`,
      '--dy': `${(Math.sin(angle) * dist - 10).toFixed(1)}px`,
      '--s': (0.55 + Math.random() * 0.9).toFixed(2),
      '--rot': `${Math.round((Math.random() - 0.5) * 160)}deg`,
      '--c': COLORS[i % COLORS.length],
      '--delay': `${Math.round(Math.random() * 50)}ms`,
    },
  }
})
</script>

<template>
  <span class="heart-burst" :style="{ left: x + 'px', top: y + 'px' }" aria-hidden="true">
    <i class="hb-glow"></i>
    <i class="hb-ring"></i>
    <svg class="hb-heart" viewBox="0 0 24 24" width="104" height="104">
      <defs>
        <linearGradient :id="gradId" x1="4.2" y1="4.4" x2="19.8" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0" stop-color="#ff9bb0" />
          <stop offset="0.48" stop-color="#ff4d6d" />
          <stop offset="1" stop-color="#ff1f4b" />
        </linearGradient>
      </defs>
      <path :d="HEART" :fill="`url(#${gradId})`" />
    </svg>
    <i
      v-for="p in particles"
      :key="p.id"
      class="hb-particle"
      :class="{ 'is-heart': p.heart }"
      :style="p.style"
    ></i>
  </span>
</template>

<style scoped>
.heart-burst {
  position: fixed;
  z-index: 7;
  width: 0;
  height: 0;
  pointer-events: none;
}
.hb-heart {
  position: absolute;
  left: -52px;
  top: -52px;
  transform-origin: center;
  filter: drop-shadow(0 8px 22px rgba(255, 45, 85, 0.55));
  animation: hb-heart 880ms cubic-bezier(0.22, 1.1, 0.36, 1) forwards;
  will-change: transform, opacity;
}
@keyframes hb-heart {
  0% { opacity: 0; transform: scale(0.25) rotate(-14deg); }
  22% { opacity: 1; transform: scale(1.22) rotate(4deg); }
  42% { transform: scale(0.96) rotate(0deg); }
  58% { transform: scale(1.04); }
  78% { opacity: 1; transform: scale(1); }
  100% { opacity: 0; transform: scale(0.82) translateY(-26px); }
}

.hb-glow {
  position: absolute;
  left: -78px;
  top: -78px;
  width: 156px;
  height: 156px;
  border-radius: 50%;
  background: radial-gradient(circle, rgba(255, 77, 109, 0.5) 0%, rgba(255, 45, 85, 0.2) 42%, transparent 70%);
  animation: hb-glow 760ms ease-out forwards;
  will-change: transform, opacity;
}
.hb-ring {
  position: absolute;
  left: -46px;
  top: -46px;
  width: 92px;
  height: 92px;
  border-radius: 50%;
  border: 2px solid rgba(255, 93, 124, 0.8);
  animation: hb-ring 700ms cubic-bezier(0.2, 0.7, 0.3, 1) forwards;
  will-change: transform, opacity;
}
@keyframes hb-glow {
  0% { transform: scale(0.2); opacity: 0.95; }
  100% { transform: scale(1.55); opacity: 0; }
}
@keyframes hb-ring {
  0% { transform: scale(0.3); opacity: 0.9; }
  100% { transform: scale(1.9); opacity: 0; }
}

.hb-particle {
  position: absolute;
  left: 0;
  top: 0;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--c);
  opacity: 0;
  animation: hb-fly 760ms cubic-bezier(0.16, 0.84, 0.3, 1) var(--delay, 0ms) forwards;
  will-change: transform, opacity;
}
.hb-particle.is-heart {
  width: 13px;
  height: 13px;
  border-radius: 0;
  -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M12 20.2c-.3 0-.6-.1-.8-.3C6.7 15.7 3.6 12.9 3.6 9.4 3.6 6.9 5.5 5 8 5c1.6 0 3 .8 4 2 1-1.2 2.4-2 4-2 2.5 0 4.4 1.9 4.4 4.4 0 3.5-3.1 6.3-7.6 10.5-.2.2-.5.3-.8.3Z' fill='%23000'/%3E%3C/svg%3E") center / contain no-repeat;
  mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M12 20.2c-.3 0-.6-.1-.8-.3C6.7 15.7 3.6 12.9 3.6 9.4 3.6 6.9 5.5 5 8 5c1.6 0 3 .8 4 2 1-1.2 2.4-2 4-2 2.5 0 4.4 1.9 4.4 4.4 0 3.5-3.1 6.3-7.6 10.5-.2.2-.5.3-.8.3Z' fill='%23000'/%3E%3C/svg%3E") center / contain no-repeat;
}
@keyframes hb-fly {
  0% { opacity: 0; transform: translate(-50%, -50%) translate(0, 0) scale(0.25) rotate(0deg); }
  15% { opacity: 1; }
  60% { opacity: 1; }
  100% { opacity: 0; transform: translate(-50%, -50%) translate(var(--dx), var(--dy)) scale(var(--s)) rotate(var(--rot)); }
}

@media (prefers-reduced-motion: reduce) {
  .hb-particle { display: none; }
}
</style>
