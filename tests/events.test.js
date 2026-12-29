import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { db, getDB } from '@/services/db'
import { rebuildIndex, search, setupSearchProjection, flushSearchProjection } from '@/services/search'
import {
  clearDomainEventListeners,
  publishDomainEvent,
  subscribeDomainEvent,
} from '@/services/events/domainEvents'
import {
  broadcastDomainEvent,
  resetTabSyncForTests,
  startTabSync,
  stopTabSync,
} from '@/services/events/tabSync'
import { withWriteLock, locksSupported } from '@/services/events/criticalSection'
import { useAppStore } from '@/stores/app'

const STORES = ['images', 'tags', 'imageTags', 'events', 'settings', 'searchIndex']

async function clearAll() {
  const database = await getDB()
  const tx = database.transaction(STORES, 'readwrite')
  for (const name of STORES) await tx.objectStore(name).clear()
  await tx.done
}

const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
const originalBC = globalThis.BroadcastChannel

beforeEach(async () => {
  clearDomainEventListeners()
  stopTabSync()
  resetTabSyncForTests()
  await clearAll()
})

afterEach(() => {
  clearDomainEventListeners()
  stopTabSync()
  if (originalBC === undefined) delete globalThis.BroadcastChannel
  else globalThis.BroadcastChannel = originalBC
  if (originalNavigatorDescriptor) Object.defineProperty(globalThis, 'navigator', originalNavigatorDescriptor)
  else delete globalThis.navigator
})

describe('领域事件总线', () => {
  it('按类型订阅/发布，支持通配符与取消订阅，订阅者异常相互隔离', () => {
    const direct = vi.fn()
    const wildcard = vi.fn()
    const bad = vi.fn(() => {
      throw new Error('boom')
    })
    const unsub = subscribeDomainEvent('media:changed', direct)
    subscribeDomainEvent('media:changed', bad)
    subscribeDomainEvent('*', wildcard)

    expect(publishDomainEvent('media:changed', { id: 7, action: 'add' })).toBe(2)
    expect(direct).toHaveBeenCalledWith({ type: 'media:changed', id: 7, action: 'add' })
    expect(wildcard).toHaveBeenCalledWith({ type: 'media:changed', id: 7, action: 'add' })

    unsub()
    publishDomainEvent('media:changed', { id: 8 })
    expect(direct).toHaveBeenCalledTimes(1)
  })
})

describe('BroadcastChannel 多标签页同步', () => {
  it('广播携带 tabId，忽略同标签页与自身消息，远端消息以 remote=true 重发到本地总线', () => {
    class FakeBroadcastChannel {
      static instances = []
      constructor(name) {
        this.name = name
        this.onmessage = null
        this.posted = []
        FakeBroadcastChannel.instances.push(this)
      }
      postMessage(data) {
        this.posted.push(data)
      }
      close() {
        this.closed = true
      }
    }
    globalThis.BroadcastChannel = FakeBroadcastChannel
    resetTabSyncForTests({ id: 'tab-a' })
    expect(startTabSync()).toBe(true)
    const channel = FakeBroadcastChannel.instances[0]
    expect(channel.name).toBe('flux-sync')

    const handler = vi.fn()
    subscribeDomainEvent('media:changed', handler)

    // 远端标签页消息：重新发布到本地事件总线并带 remote=true
    channel.onmessage({
      data: { type: 'media:changed', payload: { id: 5, action: 'update' }, tabId: 'tab-b' },
    })
    expect(handler).toHaveBeenLastCalledWith({
      type: 'media:changed',
      id: 5,
      action: 'update',
      remote: true,
      tabId: 'tab-b',
    })

    // 自身 tabId 的消息被忽略
    channel.onmessage({
      data: { type: 'media:changed', payload: { id: 6 }, tabId: 'tab-a' },
    })
    expect(handler).toHaveBeenCalledTimes(1)

    // 广播包含本标签页 tabId 与载荷
    expect(broadcastDomainEvent('tags:changed', { id: 9 })).toBe(true)
    expect(channel.posted.at(-1)).toMatchObject({
      type: 'tags:changed',
      payload: { id: 9 },
      tabId: 'tab-a',
    })
  })
})

describe('Web Locks 关键写入串行化', () => {
  it('不支持 Web Locks 时降级直接执行', async () => {
    Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true, writable: true })
    expect(locksSupported()).toBe(false)
    expect(await withWriteLock('any', async () => 42)).toBe(42)
  })

  it('同名锁任务按顺序串行执行，超时映射为可读冲突提示', async () => {
    let tail = Promise.resolve()
    const request = vi.fn((name, options, fn) => {
      const run = tail.catch(() => undefined).then(fn)
      tail = run.catch(() => undefined)
      return run
    })
    Object.defineProperty(globalThis, 'navigator', {
      value: { locks: { request } },
      configurable: true,
      writable: true,
    })
    expect(locksSupported()).toBe(true)
    const order = []
    const first = withWriteLock('lock-a', async () => {
      order.push('a-start')
      await new Promise((resolve) => setTimeout(resolve, 15))
      order.push('a-end')
      return 1
    })
    const second = withWriteLock('lock-a', async () => {
      order.push('b-start')
      order.push('b-end')
      return 2
    })
    expect(await Promise.all([first, second])).toEqual([1, 2])
    expect(order).toEqual(['a-start', 'a-end', 'b-start', 'b-end'])
    expect(request).toHaveBeenCalledWith('lock-a', expect.objectContaining({ mode: 'exclusive' }), expect.any(Function))

    // 等待锁被中止（超时）时给出中文冲突提示
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        locks: {
          request: vi.fn(async () => {
            const err = new Error('aborted')
            err.name = 'AbortError'
            throw err
          }),
        },
      },
      configurable: true,
      writable: true,
    })
    await expect(withWriteLock('lock-b', async () => 1)).rejects.toThrow(/其他标签页正在执行写入操作/)
  })
})

describe('检索投影订阅与跨标签页状态刷新', () => {
  it('媒体变更事件触发检索投影重建，清空索引缓存后仍可恢复', async () => {
    const dispose = setupSearchProjection({ debounceMs: 5 })
    const id = await db.addImage({
      hash: 'proj-1',
      originalName: '投影重建.jpg',
      caption: '事件投影自动重建',
      isDeleted: 0,
      importedAt: 1,
    })
    await flushSearchProjection()
    const ids = await search({
      query: '投影自动重建',
      tagIds: [],
      tagOp: 'or',
      favoriteOnly: false,
    })
    expect(ids).toContain(id)

    // 清空持久化索引后再次投递事件可重新生成
    await clearAll()
    await rebuildIndex()
    publishDomainEvent('library:reloaded', { remote: false })
    await flushSearchProjection()
    const cached = await (await getDB()).get('searchIndex', 'minisearch')
    expect(cached?.json).toBeTruthy()
    dispose()
  })

  it('远端 media/tags 事件驱动 app store 刷新图片与标签（多标签页感知）', async () => {
    setActivePinia(createPinia())
    const store = useAppStore()
    await store.initialize()
    const id = await db.addImage({
      hash: 'remote-image',
      originalName: 'remote.jpg',
      importedAt: 10,
      isDeleted: 0,
    })
    // 本地写入事件不带 remote，不会重复刷新（本地调用方自行维护状态）
    expect(store.images.some((i) => i.id === id)).toBe(false)

    publishDomainEvent('media:changed', { mediaType: 'image', action: 'add', id, remote: true })
    await vi.waitFor(() => expect(store.images.some((i) => i.id === id)).toBe(true))

    const tagId = await db.addTag({ name: '跨页标签', color: '#fff', category: '' })
    publishDomainEvent('tags:changed', { action: 'add', id: tagId, remote: true })
    await vi.waitFor(() => expect(store.tags.some((t) => t.id === tagId)).toBe(true))
  })
})
