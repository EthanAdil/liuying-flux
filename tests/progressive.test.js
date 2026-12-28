import { nextTick, ref } from 'vue'
import { describe, expect, it } from 'vitest'
import { useProgressiveList } from '@/composables/useProgressiveList'

describe('渐进渲染列表', () => {
  it('默认只展示前 N 条，加载更多后追加，数据变化可按 resetKey 重置', async () => {
    const list = ref(Array.from({ length: 130 }, (_, i) => i))
    const filter = ref('all')
    const { shown, hasMore, loadMore, reset, limit } = useProgressiveList(list, {
      pageSize: 60,
      resetKey: filter,
    })
    expect(shown.value).toHaveLength(60)
    expect(hasMore.value).toBe(true)
    loadMore()
    expect(shown.value).toHaveLength(120)
    expect(limit.value).toBe(120)
    loadMore()
    expect(shown.value).toHaveLength(130)
    expect(hasMore.value).toBe(false)
    loadMore()
    expect(shown.value).toHaveLength(130)

    filter.value = 'favorite'
    await nextTick()
    expect(shown.value).toHaveLength(60)
    expect(hasMore.value).toBe(true)

    list.value = [1, 2]
    reset()
    expect(shown.value).toEqual([1, 2])
    expect(hasMore.value).toBe(false)
  })
})
