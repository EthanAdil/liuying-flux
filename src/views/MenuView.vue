<script setup>
import { computed, onMounted } from 'vue'
import { useAppStore } from '@/stores/app'
import { useVideoStore } from '@/video/stores/video'
import { BUILD_SHORT } from '@/services/version'
import { useUpdateStore } from '@/stores/update'
import AppIcon from '@/components/AppIcon.vue'

/**
 * 菜单页：承接原左上角抽屉的全部入口，作为底部导航第 3 项直接展示的界面。
 */
const store = useAppStore()
const videoStore = useVideoStore()
const updateStore = useUpdateStore()

const items = [
  { to: '/library', icon: 'grid', tone: 'red', label: '图库', sub: '搜索 · 导入 · 管理' },
  { to: '/videos', icon: 'play', tone: 'blue', label: '视频', sub: '导入 · 播放 · 管理' },
  { to: '/tags', icon: 'tag', tone: 'amber', label: '标签', sub: '分组 · 合并 · 配色' },
  { to: '/settings', icon: 'settings', tone: 'green', label: '设置', sub: '推荐 · 数据 · 更新' },
]

const stats = computed(() => [
  { value: store.images.length, label: '张图片' },
  { value: videoStore.videos.length, label: '个视频' },
  { value: store.tags.length, label: '个标签' },
])

onMounted(() => {
  videoStore.initialize().catch(() => undefined)
})
</script>

<template>
  <div class="page menu-page">
    <div class="page-head sub-head">
      <div class="head-left">
        <div>
          <h1>菜单</h1>
          <div class="sub">图库 · 视频 · 标签 · 设置</div>
        </div>
      </div>
    </div>

    <div class="menu-brand">
      <span class="brand-mark"><AppIcon name="play" :size="17" /></span>
      <div class="brand-text">
        <b>流影 Flux</b>
        <span>本地图片刷览 · 数据只在本机</span>
      </div>
    </div>

    <div class="menu-stats">
      <div v-for="s in stats" :key="s.label">
        <b>{{ s.value }}</b>
        <span>{{ s.label }}</span>
      </div>
    </div>

    <div class="settings-group">
      <div class="group-label">功能入口</div>
      <div class="settings-card">
        <RouterLink v-for="item in items" :key="item.to" :to="item.to" class="settings-row">
          <span class="row-icon" :class="item.tone"><AppIcon :name="item.icon" :size="17" /></span>
          <span class="row-text">
            <b>{{ item.label }}</b>
            <small>{{ item.sub }}</small>
          </span>
          <AppIcon name="chevronRight" :size="16" class="row-chev" />
        </RouterLink>
      </div>
    </div>

    <p class="settings-foot">
      v{{ updateStore.version }} · {{ BUILD_SHORT }}<br />
      数据只保存在本机
    </p>
  </div>
</template>

<style scoped>
.menu-page { padding-bottom: calc(var(--tabbar-space) + 16px); }
.menu-brand { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; }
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
.brand-text b { display: block; font-size: 16px; font-weight: 800; letter-spacing: 0.5px; color: var(--text); }
.brand-text span { display: block; margin-top: 2px; font-size: 11px; color: var(--text-3); }
.menu-stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 16px; }
.menu-stats div {
  padding: 9px 10px;
  border-radius: 12px;
  background: var(--surface-2);
  border: 1px solid var(--line);
}
.menu-stats b { display: block; font-size: 17px; font-weight: 750; color: var(--text); font-variant-numeric: tabular-nums; }
.menu-stats span { display: block; margin-top: 1px; font-size: 11px; color: var(--text-3); }
.settings-group { margin-bottom: 16px; }
.group-label { padding: 0 4px 8px; font-size: 12px; font-weight: 600; color: var(--text-3); }
.settings-card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  overflow: hidden;
}
.settings-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px;
  border-bottom: 1px solid var(--line);
  color: var(--text);
  transition: background 0.15s ease;
}
.settings-row:last-child { border-bottom: none; }
.settings-row:active { background: var(--surface-2); }
.row-icon { flex: none; width: 34px; height: 34px; display: grid; place-items: center; border-radius: 11px; }
.row-icon.red { background: rgba(255, 45, 85, 0.16); color: var(--accent-2); }
.row-icon.blue { background: rgba(64, 200, 224, 0.14); color: #5fd3ea; }
.row-icon.amber { background: rgba(255, 176, 32, 0.14); color: #ffc45c; }
.row-icon.green { background: rgba(47, 214, 165, 0.13); color: #55e2b9; }
.row-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.row-text b { font-size: 14px; font-weight: 650; color: var(--text); }
.row-text small { font-size: 11.5px; color: var(--text-3); }
.row-chev { flex: none; color: var(--text-3); }
.settings-foot { margin: 22px 0 0; text-align: center; font-size: 11px; line-height: 1.7; color: var(--text-3); }
</style>
