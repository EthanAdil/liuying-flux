import { useRouter } from 'vue-router'

/**
 * 二级 / 三级页面统一返回：优先回到进入前的页面，深链进入时回退到指定上级路由。
 */
export function usePageBack(fallback = '/') {
  const router = useRouter()
  return function goBack() {
    const state = window.history.state
    if (state && state.back) router.back()
    else router.replace(fallback)
  }
}
