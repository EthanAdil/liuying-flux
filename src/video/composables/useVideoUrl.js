import { onBeforeUnmount, ref, toValue, watch } from 'vue'
import { videoFileUrl } from '../services/videoStorage'

/**
 * 视频/封面对象 URL 缓存（独立于图片 useImageUrl）：
 * - 同一 OPFS 文件多处展示共享一次读取与同一 URL
 * - 引用归零或组件卸载时统一撤销对象 URL，避免泄漏
 */
const entries = new Map()

function acquire(key, path) {
  let entry = entries.get(key)
  if (!entry) {
    entry = { refs: 0, promise: videoFileUrl(path).catch(() => '') }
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
 * 读取 OPFS 视频/封面路径并生成可播放/可展示的对象 URL。
 * @param path 资源路径（ref / computed / getter / 字符串）
 * @param revision 可选版本号，变化时重新读取
 */
export function useVideoUrl(path, revision) {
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
