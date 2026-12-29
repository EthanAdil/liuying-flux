// 多标签页同步通道（BroadcastChannel）：仅广播轻量变更通知，接收方重新经仓储读取。
// 不支持 BroadcastChannel 的环境自动降级为本地事件（仅本标签页生效），不阻塞主流程。

import { publishDomainEvent } from './domainEvents'

export const TAB_CHANNEL_NAME = 'flux-sync'
let tabId = `tab-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`
let channel = null
let started = false

export function getTabId() {
  return tabId
}

export function isTabSyncSupported() {
  return typeof BroadcastChannel !== 'undefined'
}

/** 启动跨标签页监听；返回是否成功建立通道 */
export function startTabSync() {
  if (started) return !!channel
  started = true
  if (!isTabSyncSupported()) return false
  try {
    channel = new BroadcastChannel(TAB_CHANNEL_NAME)
    channel.onmessage = (event) => {
      const msg = event?.data
      if (!msg || !msg.type || msg.tabId === tabId) return
      // 远端变更以 remote=true 重新发布到本地事件总线，供订阅方刷新投影与状态
      publishDomainEvent(msg.type, { ...(msg.payload || {}), remote: true, tabId: msg.tabId })
    }
    return true
  } catch {
    channel = null
    return false
  }
}

/** 向其他标签页广播领域事件（未启动通道时自动启动；不支持环境静默忽略） */
export function broadcastDomainEvent(type, payload = {}) {
  if (!type) return false
  if (!started) startTabSync()
  if (!channel) return false
  try {
    channel.postMessage({ type, payload, tabId, at: Date.now() })
    return true
  } catch {
    return false
  }
}

export function stopTabSync() {
  try {
    channel?.close?.()
  } catch {
    /* ignore */
  }
  channel = null
  started = false
}

/** 仅测试使用：重置通道与标签页 id，便于模拟双标签页 */
export function resetTabSyncForTests({ id } = {}) {
  stopTabSync()
  if (id) tabId = id
  else tabId = `tab-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`
}
