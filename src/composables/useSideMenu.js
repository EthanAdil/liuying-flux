import { ref } from 'vue'

// 侧边二级菜单的全局开关：刷图 / 发现顶部的菜单按钮负责打开，App.vue 统一渲染抽屉
const open = ref(false)

export function useSideMenu() {
  return {
    open,
    openMenu: () => {
      open.value = true
    },
    closeMenu: () => {
      open.value = false
    },
  }
}
