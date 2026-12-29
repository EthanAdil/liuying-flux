import { getDB } from './idb'

/** 设置仓储：settings 表键值读写 */
export const settingRepo = {
  async getSetting(key) {
    const row = await (await getDB()).get('settings', key)
    return row?.value
  },
  async setSetting(key, value) {
    await (await getDB()).put('settings', { key, value })
  },
  async deleteSetting(key) {
    await (await getDB()).delete('settings', key)
  },
  async getAllSettings() {
    return (await getDB()).getAll('settings')
  },
}
