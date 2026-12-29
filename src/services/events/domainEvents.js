// 轻量领域事件总线（观察者模式）：写入提交后发布，载荷仅包含变更类型与 ID；
// 订阅方按需经仓储读取最新数据，不依赖事件载荷携带完整记录。
// 订阅者异常相互隔离，事件丢失不破坏数据正确性（投影可由仓储全量重建）。

const listeners = new Map()

export const DOMAIN_EVENTS = {
  MEDIA_CHANGED: 'media:changed',
  TAGS_CHANGED: 'tags:changed',
  LIBRARY_RELOADED: 'library:reloaded',
  SETTINGS_CHANGED: 'settings:changed',
  EVENTS_CHANGED: 'events:changed',
}

export function subscribeDomainEvent(type, handler) {
  if (!type || typeof handler !== 'function') return () => {}
  let set = listeners.get(type)
  if (!set) {
    set = new Set()
    listeners.set(type, set)
  }
  set.add(handler)
  return () => {
    set.delete(handler)
    if (!set.size) listeners.delete(type)
  }
}

/** 发布事件；'*' 订阅者可收到全部类型。返回成功投递的订阅者数量 */
export function publishDomainEvent(type, payload = {}) {
  if (!type) return 0
  const targets = new Set()
  const direct = listeners.get(type)
  if (direct) for (const fn of [...direct]) targets.add(fn)
  const wildcard = listeners.get('*')
  if (wildcard) for (const fn of [...wildcard]) targets.add(fn)
  let delivered = 0
  for (const handler of targets) {
    try {
      handler({ type, ...payload })
      delivered++
    } catch {
      /* 单个订阅者失败不影响其他订阅者与写入主流程 */
    }
  }
  return delivered
}

export function clearDomainEventListeners(type) {
  if (type) listeners.delete(type)
  else listeners.clear()
}
