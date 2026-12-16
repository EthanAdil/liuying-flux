<script setup>
import { onMounted } from 'vue'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'

const store = useAppStore()
const { message, show } = useToast()

onMounted(async () => {
  try {
    await store.initialize()
  } catch (e) {
    show(e instanceof Error ? e.message : '初始化失败')
  }
})
</script>

<template>
  <div class="app-shell">
    <main class="app-main"><RouterView /></main>
    <nav class="tabbar">
      <RouterLink to="/" active-class="active"><span class="ico">▶</span>刷图</RouterLink>
      <RouterLink to="/search" active-class="active"><span class="ico">⌕</span>检索</RouterLink>
      <RouterLink to="/library" active-class="active"><span class="ico">▦</span>资源</RouterLink>
      <RouterLink to="/tags" active-class="active"><span class="ico">#</span>标签</RouterLink>
      <RouterLink to="/gallery" active-class="active"><span class="ico">✦</span>发现</RouterLink>
      <RouterLink to="/settings" active-class="active"><span class="ico">⚙</span>设置</RouterLink>
    </nav>
    <div v-if="message" class="toast">{{ message }}</div>
  </div>
</template>
