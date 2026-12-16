import { createRouter, createWebHashHistory } from 'vue-router'
import FeedView from '@/views/FeedView.vue'
import SearchView from '@/views/SearchView.vue'
import LibraryView from '@/views/LibraryView.vue'
import TagsView from '@/views/TagsView.vue'
import SettingsView from '@/views/SettingsView.vue'
import GalleryView from '@/views/GalleryView.vue'

// hash 路由：GitHub Pages 项目站点子路径刷新不会 404，无需服务端 rewrite。
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'feed', component: FeedView },
    { path: '/search', name: 'search', component: SearchView },
    { path: '/library', name: 'library', component: LibraryView },
    { path: '/tags', name: 'tags', component: TagsView },
    { path: '/gallery', name: 'gallery', component: GalleryView },
    { path: '/settings', name: 'settings', component: SettingsView },
  ],
})
