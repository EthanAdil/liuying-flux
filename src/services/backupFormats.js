// 备份格式处理器注册表（策略 + 注册表）：分发二进制容器与旧版 JSON，行为与原 restoreBackup 一致。
// handler 契约：{ id, label, detect(file, head) => boolean, restore(file, head, options) => Promise<result> }

const handlers = []

export function registerBackupFormat(handler) {
  if (!handler || !handler.id || typeof handler.detect !== 'function' || typeof handler.restore !== 'function') {
    throw new Error('无效的备份格式处理器')
  }
  const idx = handlers.findIndex((h) => h.id === handler.id)
  if (idx >= 0) handlers[idx] = handler
  else handlers.push(handler)
  return handler
}

export function listBackupFormats() {
  return handlers.map((h) => ({ id: h.id, label: h.label || h.id }))
}

/** 按注册顺序匹配首个 detect 为真的格式（旧版 JSON 兜底处理器放最后） */
export function resolveBackupFormat(file, head) {
  for (const handler of handlers) {
    if (handler.detect(file, head)) return handler
  }
  return null
}

/** 仅测试使用：重置处理器注册表 */
export function resetBackupFormats() {
  handlers.length = 0
}
