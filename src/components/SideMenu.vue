<script setup>
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '@/stores/app'
import { useUpdateStore } from '@/stores/update'
import { useDialogFocus } from '@/composables/useDialogFocus'
import { BUILD_SHORT } from '@/services/version'
import AppIcon from '@/components/AppIcon.vue'

const props = defineProps({
  open: { type: Boolean, default: false },
})
const emit = defineEmits(['close'])

const store = useAppStore()
const updateStore = useUpdateStore()
const route = useRoute()
const router = useRouter()

const items = [
  { to: '/library', icon: 'grid', label: '图库', sub: '搜索 · 导入 · 管理' },
  { to: '/videos', icon: 'play', label: '视频', sub: '导入 · 播放 · 管理' },
  { to: '/tags', icon: 'tag', label: '标签', sub: '分组 · 合并 · 配色' },
  { to: '/settings', icon: 'settings', label: '设置', sub: '推荐 · 数据 · 更新' },
]

const panel = ref(null)
useDialogFocus(panel, {
  active: () => props.open,
  onClose: () => emit('close'),
})

function isActive(to) {
  if (to === '/settings') return route.path === '/settings' || route.path.startsWith('/settings/')
  return route.path === to || route.path.startsWith(`${to}/`)
}

function go(to) {
  emit('close')
  if (route.path !== to) router.push(to)
}

function goHome() {
  emit('close')
  if (route.path !== '/') router.push('/')
}

let touchStartX = 0
function onTouchStart(e) {
  touchStartX = e.touches?.[0]?.clientX ?? 0
}
function onTouchEnd(e) {
  const endX = e.changedTouches?.[0]?.clientX ?? touchStartX
  if (endX - touchStartX < -60) emit('close')
}
</script>

<template>
  <Transition name="drawer">
    <div v-if="open" class="menu-mask" @click.self="emit('close')">
      <aside
        ref="panel"
        class="side-menu"
        role="dialog"
        aria-modal="true"
        aria-label="二级菜单"
        tabindex="-1"
        @touchstart.passive="onTouchStart"
        @touchend.passive="onTouchEnd"
      >
        <div class="menu-brand">
          <span class="brand-mark"><AppIcon name="play" :size="17" /></span>
          <div class="brand-text">
            <b>流影 Flux</b>
            <span>本地图片刷览 · 数据只在本机</span>
          </div>
        </div>

        <div class="menu-stats">
          <div><b>{{ store.images.length }}</b><span>张图片</span></div>
          <div><b>{{ store.tags.length }}</b><span>个标签</span></div>
        </div>

        <div class="menu-label">二级菜单</div>
        <nav class="menu-list" aria-label="二级导航">
          <button
            v-for="item in items"
            :key="item.to"
            type="button"
            class="menu-item"
            :class="{ on: isActive(item.to) }"
            :aria-current="isActive(item.to) ? 'page' : undefined"
            @click="go(item.to)"
          >
            <span class="menu-ico"><AppIcon :name="item.icon" :size="17" /></span>
            <span class="menu-txt">
              <b>{{ item.label }}</b>
              <span>{{ item.sub }}</span>
            </span>
            <AppIcon name="chevronRight" :size="15" class="menu-chev" />
          </button>
        </nav>

        <div class="menu-bottom">
          <button class="menu-home" type="button" @click="goHome">
            <AppIcon name="home" :size="17" />
            返回主页
          </button>
          <div class="menu-foot">
            v{{ updateStore.version }} · {{ BUILD_SHORT }}<br />
            纯前端 · 零后端 · 数据只保存在本机
          </div>
        </div>
      </aside>
    </div>
  </Transition>
</template>

<style scoped>
.menu-mask {
  position: fixed;
  inset: 0;
  z-index: 140;
  display: flex;
  background: rgba(0, 0, 0, 0.62);
  backdrop-filter: blur(3px);
  -webkit-backdrop-filter: blur(3px);
}
.side-menu {
  width: min(82vw, 320px);
  height: 100%;
  display: flex;
  flex-direction: column;
  padding: calc(20px + var(--safe-top)) 14px calc(16px + var(--safe-bottom));
  background: #101015;
  border-right: 1px solid var(--line-strong);
  box-shadow: 18px 0 50px rgba(0, 0, 0, 0.55);
  overflow-y: auto;
  outline: none;
}
.drawer-enter-active, .drawer-leave-active { transition: opacity 0.22s ease; }
.drawer-enter-active .side-menu, .drawer-leave-active .side-menu {
  transition: transform 0.24s cubic-bezier(0.2, 0.8, 0.2, 1);
}
.drawer-enter-from, .drawer-leave-to { opacity: 0; }
.drawer-enter-from .side-menu, .drawer-leave-to .side-menu { transform: translateX(-100%); }

.menu-brand { display: flex; align-items: center; gap: 10px; margin-bottom: 16px; }
.brand-mark {
  flex: none;
  width: 38px;
  height: 38px;
  display: grid;
  place-items: center;
  border-radius: 12px;
  background: linear-gradient(135deg, var(--accent), var(--accent-2));
  color: #fff;
  box-shadow: 0 8px 24px rgba(255, 45, 85, 0.28);
}
.brand-text { min-width: 0; }
.brand-text b { display: block; font-size: 17px; font-weight: 800; letter-spacing: 0.7px; color: var(--text); }
.brand-text span { display: block; margin-top: 2px; font-size: 11px; color: var(--text-3); }

.menu-stats { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 18px; }
.menu-stats div {
  padding: 9px 10px;
  border-radius: 12px;
  background: var(--surface-2);
  border: 1px solid var(--line);
}
.menu-stats b { display: block; font-size: 17px; font-weight: 750; color: var(--text); font-variant-numeric: tabular-nums; }
.menu-stats span { display: block; font-size: 11px; color: var(--text-3); margin-top: 1px; }

.menu-label {
  margin: 0 4px 8px;
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.14em;
  color: var(--text-3);
}
.menu-list { display: flex; flex-direction: column; gap: 6px; }
.menu-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px;
  border-radius: 13px;
  border: 1px solid transparent;
  background: transparent;
  text-align: left;
  color: var(--text);
  transition: background 0.15s ease, border-color 0.15s ease, transform 0.14s ease;
}
.menu-item:active { transform: scale(0.985); background: var(--surface-2); }
.menu-item.on {
  background: rgba(255, 45, 85, 0.12);
  border-color: rgba(255, 45, 85, 0.36);
}
.menu-ico {
  flex: none;
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  border-radius: 10px;
  background: var(--surface-2);
  color: var(--text-2);
}
.menu-item.on .menu-ico { background: rgba(255, 45, 85, 0.2); color: var(--accent-2); }
.menu-txt { flex: 1; min-width: 0; }
.menu-txt b { display: block; font-size: 14px; font-weight: 650; color: var(--text); }
.menu-txt span { display: block; margin-top: 2px; font-size: 11px; color: var(--text-3); }
.menu-chev { flex: none; color: var(--text-3); }

.menu-bottom { margin-top: auto; }
.menu-home {
  width: 100%;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 0 12px;
  border-radius: 13px;
  border: 1px solid var(--line-strong);
  background: var(--surface-2);
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  transition: background 0.15s ease, transform 0.14s ease;
}
.menu-home:active { background: var(--surface-3); transform: scale(0.985); }
.menu-home .app-icon { color: var(--text-2); }
.menu-foot {
  margin-top: 10px;
  padding: 10px 4px 0;
  border-top: 1px solid var(--line);
  font-size: 10.5px;
  line-height: 1.7;
  color: var(--text-3);
}
</style>
