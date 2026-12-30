import { createRouter, createWebHashHistory } from 'vue-router'
import FeedView from '@/views/FeedView.vue'
import LibraryView from '@/views/LibraryView.vue'
import TagsView from '@/views/TagsView.vue'
import SettingsView from '@/views/SettingsView.vue'
import RecommendSettingsView from '@/views/settings/RecommendSettingsView.vue'
import DataStatsView from '@/views/settings/DataStatsView.vue'
import BackupView from '@/views/settings/BackupView.vue'
import StorageView from '@/views/settings/StorageView.vue'
import UpdateView from '@/views/settings/UpdateView.vue'
import AboutView from '@/views/settings/AboutView.vue'
import GalleryView from '@/views/GalleryView.vue'
import MenuView from '@/views/MenuView.vue'
import ShareConfirmView from '@/views/ShareConfirmView.vue'

// hash 路由：GitHub Pages 项目站点子路径刷新不会 404，无需服务端 rewrite。
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'feed', component: FeedView },
    { path: '/gallery', name: 'gallery', component: GalleryView },
    { path: '/menu', name: 'menu', component: MenuView },
    // P3-01 系统分享接收预览确认页（不显示底部主导航）
    { path: '/share', name: 'share', component: ShareConfirmView },
    { path: '/library', name: 'library', component: LibraryView },
    // 视频模块独立路由（懒加载）：不引入图片模块组件、状态或服务
    { path: '/videos', name: 'videos', component: () => import('@/video/views/VideoLibraryView.vue') },
    {
      path: '/videos/:id',
      name: 'video-detail',
      component: () => import('@/video/views/VideoDetailView.vue'),
    },
    // 旧「检索」路由兼容：合并进图库
    { path: '/search', redirect: '/library' },
    { path: '/tags', name: 'tags', component: TagsView },
    { path: '/settings', name: 'settings', component: SettingsView },
    { path: '/settings/recommend', name: 'settings-recommend', component: RecommendSettingsView },
    { path: '/settings/data', name: 'settings-data', component: DataStatsView },
    { path: '/settings/backup', name: 'settings-backup', component: BackupView },
    { path: '/settings/storage', name: 'settings-storage', component: StorageView },
    { path: '/settings/update', name: 'settings-update', component: UpdateView },
    { path: '/settings/about', name: 'settings-about', component: AboutView },
  ],
})
