// 领域事件发布辅助：本地总线 + 跨标签页广播（载荷只含类型/ID/动作，不含完整记录）。

import { publishDomainEvent } from './domainEvents'
import { broadcastDomainEvent } from './tabSync'

function emit(type, payload = {}) {
  const data = { ...payload }
  publishDomainEvent(type, data)
  broadcastDomainEvent(type, data)
}

export function emitMediaChanged(payload = {}) {
  emit('media:changed', payload)
}

export function emitTagsChanged(payload = {}) {
  emit('tags:changed', payload)
}

export function emitLibraryReloaded(payload = {}) {
  emit('library:reloaded', payload)
}

export function emitSettingsChanged(payload = {}) {
  emit('settings:changed', payload)
}

export function emitEventsChanged(payload = {}) {
  emit('events:changed', payload)
}
