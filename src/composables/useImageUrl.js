import { onBeforeUnmount, ref, toValue, watch } from 'vue'
import { fileUrl } from '@/services/storage'

/**
 * 共享的对象 URL 缓存：同一 OPFS 文件（含预加载与正式展示）只读取一次并复用同一 URL，
 * 让浏览器图片缓存与解码结果真正生效；引用归零后统一回收。
 */
const entries = new Map()

function acquire(key, path) {
  let entry = entries.get(key)
  if (!entry) {
    entry = { refs: 0, promise: fileUrl(path).catch(() => '') }
    entries.set(key, entry)
  }
  entry.refs++
  return entry
}

function release(key) {
  const entry = entries.get(key)
  if (!entry) return
  entry.refs--
  if (entry.refs > 0) return
  entries.delete(key)
  entry.promise.then((url) => {
    if (url) URL.revokeObjectURL(url)
  })
}

/**
 * 读取 OPFS 图片并生成可展示的对象 URL。
 * @param path 图片路径（ref / computed / getter / 字符串）
 * @param revision 可选版本号：派生图被后台重写后递增，用于触发重新读取
 */
export function useImageUrl(path, revision) {
  const url = ref('')
  let displayedKey = ''
  let seq = 0

  async function load(p, rev) {
    const my = ++seq
    if (!p) {
      url.value = ''
      if (displayedKey) {
        release(displayedKey)
        displayedKey = ''
      }
      return
    }
    const key = `${p}@${rev ?? ''}`
    const entry = acquire(key, p)
    const next = await entry.promise
    if (my !== seq) {
      release(key)
      return
    }
    if (displayedKey === key) {
      release(key)
    } else {
      if (displayedKey) release(displayedKey)
      displayedKey = key
    }
    url.value = next || ''
  }

  watch(
    () => [toValue(path), toValue(revision)],
    ([p, rev]) => load(p, rev),
    { immediate: true },
  )

  onBeforeUnmount(() => {
    seq++
    if (displayedKey) {
      release(displayedKey)
      displayedKey = ''
    }
  })

  return { url }
}
