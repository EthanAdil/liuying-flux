<script setup>
defineProps({
  name: { type: String, required: true },
  size: { type: [Number, String], default: 20 },
  stroke: { type: [Number, String], default: 1.8 },
})

// 视频模块专属图标集（暂停/音量/重播等），独立于全局 AppIcon，避免改动共享组件
const paths = {
  play: '<path d="M8 5.4v13.2L19.4 12z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="7" y="5.5" width="3.4" height="13" rx="1" fill="currentColor" stroke="none"/><rect x="13.6" y="5.5" width="3.4" height="13" rx="1" fill="currentColor" stroke="none"/>',
  volume: '<path d="M4.5 9.5v5h3.4L12.5 18V6L7.9 9.5Z"/><path d="M15.6 9.2a4 4 0 0 1 0 5.6"/><path d="M18 6.8a7.4 7.4 0 0 1 0 10.4"/>',
  mute: '<path d="M4.5 9.5v5h3.4L12.5 18V6L7.9 9.5Z"/><path d="m16 9.6 4.4 4.8"/><path d="m20.4 9.6-4.4 4.8"/>',
  replay: '<path d="M4.6 12a7.4 7.4 0 1 0 2.2-5.2"/><path d="M4.4 4.6v4.6h4.6"/>',
  refresh: '<path d="M20 11.2A8 8 0 1 0 17.7 18"/><path d="M20 5.2v6h-6"/>',
  loop: '<path d="M17 2.5 20.5 6 17 9.5"/><path d="M3.5 11V9a3 3 0 0 1 3-3h14"/><path d="M7 21.5 3.5 18 7 14.5"/><path d="M20.5 13v2a3 3 0 0 1-3 3h-14"/>',
  compress: '<path d="M9 4H4v5"/><path d="M15 4h5v5"/><path d="M9 20H4v-5"/><path d="M15 20h5v-5"/><path d="M9 9h6v6H9z"/>',
  videoPlus: '<rect x="3" y="5.5" width="13" height="13" rx="2.6"/><path d="m16 10 5-2.8v9.6L16 14z"/><path d="M9.5 9v6"/><path d="M6.5 12h6"/>',
  spinner: '<path d="M12 3.2a8.8 8.8 0 1 0 8.8 8.8"/>',
}
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="stroke"
    stroke-linecap="round"
    stroke-linejoin="round"
    class="app-icon"
    aria-hidden="true"
    v-html="paths[name] || ''"
  ></svg>
</template>
