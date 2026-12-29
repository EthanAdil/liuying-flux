// Web Locks 关键写入串行化（跨标签页互斥）：不支持时降级为直接执行，不阻塞单标签页使用。

export const WRITE_LOCKS = {
  IMAGE_IMPORT: 'flux-import',
  VIDEO_IMPORT: 'flux-video-import',
  RESTORE_BACKUP: 'flux-restore',
  MEDIA_BATCH: 'flux-media-batch',
  TAG_BATCH: 'flux-tag-batch',
  TAG_MERGE: 'flux-tag-merge',
  VIDEO_COMPRESS: 'flux-video-compress',
}

export function locksSupported() {
  return typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function'
}

/**
 * 在命名独占锁内执行关键写入；默认 20 秒等待超时，超时给出可读提示。
 * @template T
 * @param {string} name 锁名称（WRITE_LOCKS）
 * @param {() => Promise<T>|T} fn 写入任务
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<T>}
 */
export async function withWriteLock(name, fn, { timeoutMs = 20000 } = {}) {
  if (!name || typeof fn !== 'function') throw new Error('无效的锁参数')
  if (!locksSupported()) return fn()
  let timer = 0
  let controller = null
  const requestOptions = { mode: 'exclusive' }
  if (timeoutMs > 0 && typeof AbortController !== 'undefined') {
    controller = new AbortController()
    requestOptions.signal = controller.signal
    timer = setTimeout(() => controller.abort(), timeoutMs)
  }
  try {
    return await navigator.locks.request(name, requestOptions, () => fn())
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('其他标签页正在执行写入操作，请稍后重试')
    }
    throw err
  } finally {
    if (timer) clearTimeout(timer)
  }
}
