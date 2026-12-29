import { getDB } from './idb'
import { emitSettingsChanged } from '@/services/events/publish'

/** 设置仓储：settings 表键值读写 */
export const settingRepo = {
  async getSetting(key) {
    const row = await (await getDB()).get('settings', key)
    return row?.value
  },
  async setSetting(key, value) {
    await (await getDB()).put('settings', { key, value })
    emitSettingsChanged({ action: 'set', key })
  },
  async deleteSetting(key) {
    await (await getDB()).delete('settings', key)
    emitSettingsChanged({ action: 'delete', key })
  },
  async getAllSettings() {
    return (await getDB()).getAll('settings')
  },
}
