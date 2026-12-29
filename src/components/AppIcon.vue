<script setup>
defineProps({
  name: { type: String, required: true },
  size: { type: [Number, String], default: 22 },
  stroke: { type: [Number, String], default: 1.8 },
})

// 线性图标集（24×24，currentColor 描边）
const paths = {
  play: '<path d="M8 5.4v13.2L19.4 12z" fill="currentColor" stroke="none"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m16.2 16.2 4.8 4.8"/>',
  grid: '<rect x="3.6" y="3.6" width="6.8" height="6.8" rx="1.8"/><rect x="13.6" y="3.6" width="6.8" height="6.8" rx="1.8"/><rect x="3.6" y="13.6" width="6.8" height="6.8" rx="1.8"/><rect x="13.6" y="13.6" width="6.8" height="6.8" rx="1.8"/>',
  tag: '<path d="M20.6 13.2 13.4 20.4a2 2 0 0 1-2.8 0L3 12.8V3h9.8l7.8 7.4a2 2 0 0 1 0 2.8Z"/><circle cx="7.6" cy="7.6" r="1.2" fill="currentColor" stroke="none"/>',
  sparkles: '<path d="m12 3.2 1.7 4.8 4.8 1.7-4.8 1.7L12 16.2l-1.7-4.8L5.5 9.7l4.8-1.7z"/><path d="m18.4 15.2.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z"/>',
  settings: '<path d="M4 7h8.5"/><path d="M17.5 7H20"/><circle cx="15" cy="7" r="2.2"/><path d="M4 17h3"/><path d="M12 17h8"/><circle cx="9.5" cy="17" r="2.2"/>',
  heart: '<path d="M12 20.2c-.3 0-.6-.1-.8-.3C6.7 15.7 3.6 12.9 3.6 9.4 3.6 6.9 5.5 5 8 5c1.6 0 3 .8 4 2 1-1.2 2.4-2 4-2 2.5 0 4.4 1.9 4.4 4.4 0 3.5-3.1 6.3-7.6 10.5-.2.2-.5.3-.8.3Z"/>',
  heartFill: '<path d="M12 20.2c-.3 0-.6-.1-.8-.3C6.7 15.7 3.6 12.9 3.6 9.4 3.6 6.9 5.5 5 8 5c1.6 0 3 .8 4 2 1-1.2 2.4-2 4-2 2.5 0 4.4 1.9 4.4 4.4 0 3.5-3.1 6.3-7.6 10.5-.2.2-.5.3-.8.3Z" fill="currentColor"/>',
  hash: '<path d="M9.6 4 7.9 20"/><path d="M16.1 4l-1.7 16"/><path d="M4.6 9h15.2"/><path d="M4 15h15.2"/>',
  close: '<path d="m6 6 12 12"/><path d="M18 6 6 18"/>',
  check: '<path d="m4.8 12.6 4.8 4.8L19.4 7"/>',
  trash: '<path d="M4 7h16"/><path d="M9.2 7V4.6h5.6V7"/><path d="m6.6 7 .8 12c.1 1.1 1 1.9 2.1 1.9h5c1.1 0 2-.8 2.1-1.9l.8-12"/><path d="M10.2 11v5.6"/><path d="M13.8 11v5.6"/>',
  folder: '<path d="M3.5 7.5c0-1.1.9-2 2-2h3.7l2 2.4h7.3c1.1 0 2 .9 2 2V18c0 1.1-.9 2-2 2H5.5c-1.1 0-2-.9-2-2Z"/>',
  plus: '<path d="M12 5.2v13.6"/><path d="M5.2 12h13.6"/>',
  upload: '<path d="M12 16.2V5.4"/><path d="m7.2 10.2 4.8-4.8 4.8 4.8"/><path d="M5 19.2h14"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.6"/><circle cx="9" cy="10" r="1.6"/><path d="m5 17.2 4.4-4.1 3.1 2.7 2.9-2.4 3.6 3.8"/>',
  imagePlus: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.6"/><circle cx="9" cy="10" r="1.6"/><path d="m5 17.2 4.4-4.1 3.1 2.7 2.9-2.4 3.6 3.8"/><path d="M17.5 3v4"/><path d="M15.5 5h4"/>',
  chevronDown: '<path d="m6 9.5 6 6 6-6"/>',
  arrowLeft: '<path d="M19.5 12H4.8"/><path d="m10.8 6-6 6 6 6"/>',
  arrowDown: '<path d="M12 4.5v14.7"/><path d="m6 13.2 6 6 6-6"/>',
  arrowUp: '<path d="M12 19.5V4.8"/><path d="m6 10.8 6-6 6 6"/>',
  more: '<circle cx="5.2" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="18.8" cy="12" r="1.3" fill="currentColor" stroke="none"/>',
  refresh: '<path d="M20 11.2A8 8 0 1 0 17.7 18"/><path d="M20 5.2v6h-6"/>',
  info: '<circle cx="12" cy="12" r="8.8"/><path d="M12 11v5.2"/><circle cx="12" cy="7.9" r="1" fill="currentColor" stroke="none"/>',
  eye: '<path d="M2.6 12S6.1 5.9 12 5.9 21.4 12 21.4 12 17.9 18.1 12 18.1 2.6 12 2.6 12Z"/><circle cx="12" cy="12" r="2.7"/>',
  download: '<path d="M12 5v10.4"/><path d="m7.2 11.4 4.8 4.8 4.8-4.8"/><path d="M5 20h14"/>',
  external: '<path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18 14v4.4c0 .9-.7 1.6-1.6 1.6H5.6c-.9 0-1.6-.7-1.6-1.6V7.6C4 6.7 4.7 6 5.6 6H10"/>',
  spark: '<path d="m12 2.8 2.4 6.8 6.8 2.4-6.8 2.4L12 21.2l-2.4-6.8L2.8 12l6.8-2.4z"/>',
  sliders: '<path d="M4 7h8"/><path d="M17 7h3"/><circle cx="14.5" cy="7" r="2.2"/><path d="M4 17h3"/><path d="M12 17h8"/><circle cx="9.5" cy="17" r="2.2"/>',
  clock: '<circle cx="12" cy="12" r="8.8"/><path d="M12 7.2V12l3.2 2"/>',
  grid3: '<rect x="3.6" y="3.6" width="6.8" height="6.8" rx="1.8"/><rect x="13.6" y="3.6" width="6.8" height="6.8" rx="1.8"/><rect x="3.6" y="13.6" width="6.8" height="6.8" rx="1.8"/><rect x="13.6" y="13.6" width="6.8" height="6.8" rx="1.8"/>',
  expand: '<path d="M9 4.5H4.5V9"/><path d="M15 4.5h4.5V9"/><path d="M9 19.5H4.5V15"/><path d="M15 19.5h4.5V15"/>',
  filter: '<path d="M4 6h16"/><path d="M7.5 12h9"/><path d="M10.5 18h3"/>',
  merge: '<path d="M7 5v5a4 4 0 0 0 4 4h6"/><path d="m14 11 3 3-3 3"/><path d="M7 19v-5"/>',
  menu: '<path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h10"/>',
  home: '<path d="M4.2 10.6 12 4.2l7.8 6.4"/><path d="M6 9.4V19a1.4 1.4 0 0 0 1.4 1.4h9.2A1.4 1.4 0 0 0 18 19V9.4"/><path d="M10 20.4v-5.2h4v5.2"/>',
  chevronRight: '<path d="m9 5.5 6.5 6.5L9 18.5"/>',
  shield: '<path d="M12 3.2 19 6v5.4c0 4.4-2.9 7.8-7 9.4-4.1-1.6-7-5-7-9.4V6z"/><path d="m8.8 12.1 2.2 2.2 4.2-4.3"/>',
  spinner: '<path d="M12 3.2a8.8 8.8 0 1 0 8.8 8.8" />',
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
