/* P3-01 Web Share Target Service Worker 插件
 * 由 vite.config.js 的 workbox.importScripts 注入生成的 sw.js。
 * 拦截 manifest share_target.action 的 POST（multipart/form-data），
 * 将图片/视频写入 IndexedDB 暂存区后重定向到应用内 #/share 预览确认页。
 * 与 src/services/shareTarget.js 共用库名与结构；确认前不写 OPFS/数据库。
 */
(() => {
  const DB_NAME = 'flux-share-target'
  const DB_VERSION = 1
  const STORE = 'pending'
  const MAX_AGE_MS = 10 * 60 * 1000

  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE)) {
          const store = db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true })
          store.createIndex('batchId', 'batchId', { unique: false })
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  }

  async function stageFiles(batchId, files, now) {
    const db = await openDB()
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite')
        const store = tx.objectStore(STORE)
        const cursorReq = store.openCursor()
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result
          if (!cursor) return
          if (now - (cursor.value.addedAt || 0) > MAX_AGE_MS) cursor.delete()
          cursor.continue()
        }
        for (const file of files) {
          store.add({
            batchId,
            addedAt: now,
            name: file.name || `share-${Date.now()}`,
            type: file.type || '',
            size: file.size || 0,
            blob: file,
          })
        }
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
      })
    } finally {
      db.close()
    }
  }

  async function handleSharePost(request) {
    let form
    try {
      form = await request.formData()
    } catch {
      return new Response('分享请求解析失败', { status: 400 })
    }
    const files = form
      .getAll('files')
      .filter((f) => f && typeof f.size === 'number' && f.size > 0)
    if (!files.length) return new Response('未收到分享文件', { status: 400 })
    const now = Date.now()
    const batchId = `${now}-${Math.random().toString(36).slice(2, 8)}`
    try {
      await stageFiles(batchId, files, now)
    } catch {
      return new Response('分享暂存失败，请使用应用内导入', { status: 500 })
    }
    return Response.redirect(new URL('#/share', self.registration.scope).href, 303)
  }

  self.addEventListener('fetch', (event) => {
    const request = event.request
    if (request.method !== 'POST') return
    let action
    try {
      action = new URL('share-target', self.registration.scope).href
    } catch {
      return
    }
    if (request.url !== action) return
    event.respondWith(handleSharePost(request))
  })
})()
