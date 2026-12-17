<script setup>
import { onMounted } from 'vue'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import AppIcon from '@/components/AppIcon.vue'

const store = useAppStore()
const { message, show } = useToast()

const tabs = [
  { to: '/', icon: 'play', label: '刷图' },
  { to: '/search', icon: 'search', label: '检索' },
  { to: '/library', icon: 'grid', label: '资源' },
  { to: '/tags', icon: 'tag', label: '标签' },
  { to: '/gallery', icon: 'sparkles', label: '发现' },
  { to: '/settings', icon: 'settings', label: '设置' },
]

onMounted(async () => {
  try {
    await store.initialize()
    // Chrome：初始化后尝试获得持久化存储，降低被浏览器清理的概率（不阻塞首屏）
    store.ensurePersistentStorage().catch(() => undefined)
  } catch (e) {
    show(e instanceof Error ? e.message : '初始化失败')
  }
})
</script>

<template>
  <div class="app-shell">
    <main class="app-main">
      <RouterView v-slot="{ Component }">
        <Transition name="page-fade" mode="out-in">
          <component :is="Component" />
        </Transition>
      </RouterView>
    </main>

    <nav class="tabbar" aria-label="主导航">
      <RouterLink
        v-for="t in tabs"
        :key="t.to"
        :to="t.to"
        exact-active-class="active"
        :aria-label="t.label"
      >
        <AppIcon :name="t.icon" :size="21" :stroke="1.7" />
        <span>{{ t.label }}</span>
      </RouterLink>
    </nav>

    <Transition name="toast">
      <div v-if="message" class="toast" role="status">{{ message }}</div>
    </Transition>
  </div>
</template>
