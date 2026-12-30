import { describe, expect, it, vi } from 'vitest'
import { reactive, ref } from 'vue'
import {
  buildFeedLeaveEvent,
  buildRevisitEvent,
  useFeedController,
} from '@/composables/useFeedController'
import {
  buildDuplicateMessage,
  summarizeImport,
  useLibraryImport,
} from '@/composables/useLibraryImport'
import { useLibrarySelection } from '@/composables/useLibrarySelection'
import { useTapGesture } from '@/composables/useTapGesture'

describe('useFeedController 与事件构造', () => {
  it('视频离开事件区分完播/快划，图片沿用 dwell/zoomed 口径', () => {
    expect(
      buildFeedLeaveEvent({
        prevId: 'v:1',
        prevMedia: { mediaType: 'video', durationMs: 3000 },
        stats: { watchedMs: 2500, duration: 3, progress: 1, completed: true },
      }),
    ).toEqual({
      imageId: 'v:1',
      mediaType: 'video',
      type: 'view',
      dwellMs: 2500,
      playMs: 2500,
      durationMs: 3000,
      progress: 1,
      completed: 1,
    })
    expect(
      buildFeedLeaveEvent({
        prevId: 'v:2',
        prevMedia: { mediaType: 'video' },
        stats: { watchedMs: 200, duration: 5, progress: 0.04, completed: false },
      }),
    ).toMatchObject({ type: 'skip', playMs: 200, completed: 0 })
    expect(
      buildFeedLeaveEvent({ prevId: 3, prevMedia: { mediaType: 'image' }, dwellMs: 600 }),
    ).toEqual({ imageId: 3, type: 'skip', dwellMs: 600, zoomed: false })
    expect(
      buildFeedLeaveEvent({ prevId: 4, prevMedia: { mediaType: 'image' }, dwellMs: 3000, zoomed: true }),
    ).toEqual({ imageId: 4, type: 'view', dwellMs: 3000, zoomed: true })
    expect(buildFeedLeaveEvent({ prevId: null })).toBeNull()
    expect(buildRevisitEvent('v:9')).toEqual({
      imageId: 'v:9',
      type: 'revisit',
      dwellMs: 0,
      mediaType: 'video',
    })
    expect(buildRevisitEvent(2)).toEqual({ imageId: 2, type: 'revisit', dwellMs: 0 })
  })

  it('控制器解析混合媒体、切图时上报视频完播事件并调用 hooks', async () => {
    const store = reactive({
      images: [{ id: 1, importedAt: 1 }],
      feed: [],
      bag: null,
      feedMode: 'random',
      nextImage: vi.fn(),
      resetFeed: vi.fn(async () => undefined),
      recordEvent: vi.fn(async () => undefined),
      consumePendingFeed: vi.fn(() => null),
    })
    const videoStore = reactive({
      records: [{ id: 2, type: 'video', originalName: 'v.mp4', durationMs: 3000 }],
      videos: [{ id: 2 }],
    })
    const onBeforeSwitch = vi.fn()
    const onSwitched = vi.fn()
    const controller = useFeedController({
      store,
      videoStore,
      show: vi.fn(),
      hooks: { onBeforeSwitch, onSwitched },
    })

    controller.setActive('v:2')
    expect(controller.activeMedia.value).toMatchObject({
      id: 'v:2',
      mediaId: 2,
      mediaType: 'video',
      originalName: 'v.mp4',
    })
    controller.onVideoProgress({ watchedMs: 2600, duration: 3, progress: 1, completed: true })
    store.nextImage.mockReturnValueOnce(1)
    await controller.advance()

    expect(onBeforeSwitch).toHaveBeenCalledTimes(1)
    expect(onSwitched).toHaveBeenCalledWith(1)
    expect(controller.activeId.value).toBe(1)
    expect(controller.activeMedia.value).toMatchObject({ id: 1, mediaType: 'image' })
    expect(store.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        imageId: 'v:2',
        mediaType: 'video',
        type: 'view',
        playMs: 2600,
        completed: 1,
        progress: 1,
      }),
    )
    expect(controller.total.value).toBe(2)
  })

  it('回看上一项后再次前进仍回到原项，不跳过已生成队列', async () => {
    const queue = [1, 2, 3, 4]
    let issued = 1
    const store = reactive({
      images: queue.map((id) => ({ id, importedAt: 1 })),
      feed: [1],
      bag: null,
      feedMode: 'personal',
      nextImage: vi.fn(() => {
        const id = queue[issued++]
        if (id === undefined) return undefined
        store.feed.push(id)
        return id
      }),
      resetFeed: vi.fn(async () => undefined),
      recordEvent: vi.fn(async () => undefined),
      consumePendingFeed: vi.fn(() => null),
    })
    const videoStore = reactive({ records: [], videos: [] })
    const controller = useFeedController({ store, videoStore })

    controller.setActive(1)
    await controller.advance()
    expect(controller.activeId.value).toBe(2)
    await controller.goBack()
    expect(controller.activeId.value).toBe(1)
    await controller.advance()
    expect(controller.activeId.value).toBe(2)
    expect(store.nextImage).toHaveBeenCalledTimes(1)
    await controller.advance()
    expect(controller.activeId.value).toBe(3)
    await controller.goBack()
    await controller.goBack()
    await controller.advance()
    expect(controller.activeId.value).toBe(2)
    expect(store.feed).toEqual([1, 2, 3])
  })

  it('pendingFeed 消费成功时返回 true 并设置当前项', () => {
    const store = reactive({
      images: [{ id: 1 }],
      feed: [],
      bag: null,
      feedMode: 'random',
      nextImage: vi.fn(),
      resetFeed: vi.fn(),
      recordEvent: vi.fn(),
      consumePendingFeed: vi.fn(() => 1),
    })
    const videoStore = reactive({ records: [], videos: [] })
    const controller = useFeedController({ store, videoStore })
    expect(controller.initFromPendingOrFeed()).toBe(true)
    expect(controller.activeId.value).toBe(1)
  })
})

describe('useLibraryImport / useLibrarySelection', () => {
  it('导入摘要与重复文案生成', () => {
    expect(
      summarizeImport({
        imported: 2,
        duplicateImported: 1,
        duplicated: 1,
        failed: 1,
        quotaWarning: true,
      }),
    ).toBe('导入 2 张（含重复导入 1 张） · 跳过重复 1 张 · 失败 1 张 · 存储余量可能不足')
    expect(summarizeImport({})).toBe('没有可导入的图片')
    expect(buildDuplicateMessage({ duplicates: [{ name: 'a.jpg' }] })).toContain('图片「a.jpg」')
    const multi = buildDuplicateMessage({
      duplicates: Array.from({ length: 7 }, (_, i) => ({ name: `p${i}.jpg` })),
    })
    expect(multi).toContain('以下 7 张图片')
    expect(multi).toContain('另有 2 张')
  })

  it('确认重复导入后调用 store.importPicked 并记录结果', async () => {
    const show = vi.fn()
    const onChanged = vi.fn()
    const store = {
      ensurePersistentStorage: vi.fn(async () => 'granted'),
      importPicked: vi.fn(async (files, hooks) => {
        hooks.onProgress?.({ index: 1, total: 1, name: 'a.jpg', stage: 'hash', percent: 50 })
        return {
          imported: 1,
          duplicated: 0,
          duplicateImported: 0,
          failed: 0,
          errors: [],
          quotaWarning: false,
        }
      }),
    }
    const imp = useLibraryImport({ store, show, hooks: { onChanged } })
    imp.duplicateDialog.value = {
      files: [{ name: 'a.jpg' }],
      hashes: ['h1'],
      duplicates: [{ name: 'a.jpg' }],
    }
    expect(imp.duplicateMessage.value).toContain('a.jpg')
    imp.confirmDuplicateImport()
    await vi.waitFor(() => expect(imp.importResult.value?.imported).toBe(1))
    expect(store.importPicked).toHaveBeenCalledTimes(1)
    expect(store.importPicked.mock.calls[0][1]).toMatchObject({
      hashes: ['h1'],
      allowDuplicates: true,
    })
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(show).toHaveBeenCalled()
  })

  it('批量选择只选取图片项，收藏/删除两次确认流程正确', async () => {
    const results = ref([{ id: 1 }, { id: 'v:2' }, { id: 3 }])
    const store = reactive({
      images: [
        { id: 1, isFavorite: 0 },
        { id: 3, isFavorite: 0 },
      ],
      setFavoriteMany: vi.fn(async () => undefined),
      tagsForImage: vi.fn(async () => []),
      applyTagMany: vi.fn(async () => undefined),
      softDeleteMany: vi.fn(async () => undefined),
    })
    const show = vi.fn()
    const schedule = vi.fn()
    const selection = useLibrarySelection({
      store,
      show,
      results,
      resetPaging: vi.fn(),
      schedule,
    })
    expect(selection.selectableIds.value).toEqual([1, 3])
    selection.toggleSelectMode()
    selection.selectAll()
    expect(selection.selectedIds.value).toEqual([1, 3])
    expect(selection.allSelected.value).toBe(true)

    await selection.batchFavorite()
    expect(store.setFavoriteMany).toHaveBeenCalledWith([1, 3], true)
    expect(schedule).toHaveBeenCalled()

    await selection.batchDelete()
    expect(selection.confirmBatchDelete.value).toBe(true)
    expect(store.softDeleteMany).not.toHaveBeenCalled()
    await selection.batchDelete()
    expect(store.softDeleteMany).toHaveBeenCalledWith([1, 3])
    expect(selection.selecting.value).toBe(false)
    expect(selection.selectedIds.value).toEqual([])
  })
})

describe('useTapGesture 乐观单击与双击消歧', () => {
  function withBrowserTimers(fn) {
    vi.useFakeTimers()
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    })
    try {
      fn()
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  }

  it('抬手立即触发 onTapStart，确认单击后才触发 onTap', () => {
    withBrowserTimers(() => {
      const onTapStart = vi.fn()
      const onTap = vi.fn()
      const onTapCancel = vi.fn()
      const onDoubleTap = vi.fn()
      const g = useTapGesture({ delay: 260, onTapStart, onTap, onTapCancel, onDoubleTap })
      g.handle({ clientX: 10, clientY: 20 })
      expect(onTapStart).toHaveBeenCalledTimes(1)
      expect(onTap).not.toHaveBeenCalled()
      vi.advanceTimersByTime(260)
      expect(onTap).toHaveBeenCalledTimes(1)
      expect(onTap.mock.calls[0][0]).toMatchObject({ x: 10, y: 20 })
      expect(onTapCancel).not.toHaveBeenCalled()
    })
  })

  it('双击命中时回滚乐观动作，只触发喜欢不触发确认单击', () => {
    withBrowserTimers(() => {
      const onTapStart = vi.fn()
      const onTap = vi.fn()
      const onTapCancel = vi.fn()
      const onDoubleTap = vi.fn()
      const g = useTapGesture({ delay: 260, onTapStart, onTap, onTapCancel, onDoubleTap })
      g.handle({ clientX: 10, clientY: 20 })
      expect(onTapStart).toHaveBeenCalledTimes(1)
      g.handle({ clientX: 14, clientY: 24 })
      expect(onTapCancel).toHaveBeenCalledTimes(1)
      expect(onDoubleTap).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(400)
      expect(onTap).not.toHaveBeenCalled()
      expect(onTapStart).toHaveBeenCalledTimes(1)
    })
  })

  it('滑动取消时回滚乐观动作，卸载时不回滚', () => {
    withBrowserTimers(() => {
      const onTapStart = vi.fn()
      const onTapCancel = vi.fn()
      const g = useTapGesture({ delay: 260, onTapStart, onTapCancel })
      g.handle({ clientX: 10, clientY: 20 })
      g.cancelPending()
      expect(onTapCancel).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(300)
      g.handle({ clientX: 10, clientY: 20 })
      g.cancel()
      expect(onTapCancel).toHaveBeenCalledTimes(1)
    })
  })
})
