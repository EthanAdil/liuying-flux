<script setup>
import { computed, onBeforeUnmount, onMounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useAppStore } from '@/stores/app'
import { useUpdateStore } from '@/stores/update'
import { useToast } from '@/composables/useToast'
import { useSideMenu } from '@/composables/useSideMenu'
import AppIcon from '@/components/AppIcon.vue'
import UpdateBanner from '@/components/UpdateBanner.vue'
import SideMenu from '@/components/SideMenu.vue'

const store = useAppStore()
const updateStore = useUpdateStore()
const route = useRoute()
const { message, show } = useToast()
const { open: menuOpen, closeMenu } = useSideMenu()

// 一级入口只保留「刷图」与「发现」；图库 / 标签 / 设置收进侧边二级菜单
const tabs = [
  { to: '/', icon: 'play', label: '刷图' },
  { to: '/gallery', icon: 'sparkles', label: '发现' },
]
const showTabbar = computed(() => route.path === '/' || route.path === '/gallery')

watch(() => route.path, (path) => updateStore.setRoute(path), { immediate: true })

onMounted(async () => {
  // 版本/刷新状态独立初始化，不阻塞首屏
  updateStore.boot().catch(() => undefined)
  try {
    await store.initialize()
    // Chrome：初始化后尝试获得持久化存储，降低被浏览器清理的概率
    store.ensurePersistentStorage().catch(() => undefined)
  } catch (e) {
    show(e instanceof Error ? e.message : '初始化失败')
  }
})
onBeforeUnmount(() => updateStore.dispose())
</script>

<template>
  <div class="app-shell" :class="{ 'has-tabbar': showTabbar }">
    <main class="app-main">
      <RouterView v-slot="{ Component }">
        <Transition name="page-fade" mode="out-in">
          <component :is="Component" />
        </Transition>
      </RouterView>
    </main>

    <nav v-if="showTabbar" class="tabbar" aria-label="主导航">
      <RouterLink
        v-for="t in tabs"
        :key="t.to"
        :to="t.to"
        exact-active-class="active"
        :aria-label="t.label"
      >
        <AppIcon :name="t.icon" :size="18" :stroke="1.7" />
        <span>{{ t.label }}</span>
      </RouterLink>
    </nav>

    <SideMenu :open="menuOpen" @close="closeMenu" />

    <UpdateBanner />

    <Transition name="toast">
      <div v-if="message" class="toast" role="status">{{ message }}</div>
    </Transition>
  </div>
</template>
