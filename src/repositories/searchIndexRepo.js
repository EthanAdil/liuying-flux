import { getDB } from './idb'

/** 检索索引缓存仓储：searchIndex 表只保存可重建缓存，不进备份 */
export const searchIndexRepo = {
  async getIndex(id) {
    const d = await getDB()
    if (!d.objectStoreNames.contains('searchIndex')) return undefined
    return d.get('searchIndex', id)
  },
  async putIndex(row) {
    const d = await getDB()
    if (!d.objectStoreNames.contains('searchIndex')) return false
    await d.put('searchIndex', row)
    return true
  },
}
