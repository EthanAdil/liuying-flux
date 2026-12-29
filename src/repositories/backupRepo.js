import { getDB } from './idb'
import { emitLibraryReloaded } from '@/services/events/publish'

export const BACKUP_DATA_STORES = ['images', 'tags', 'imageTags', 'events', 'settings']

/** 备份恢复专用仓储：清空现有业务表后单事务写入，保证覆盖恢复不残留旧记录 */
export const backupRepo = {
  async replaceAllData(data) {
    const database = await getDB()
    const tx = database.transaction(BACKUP_DATA_STORES, 'readwrite')
    for (const name of BACKUP_DATA_STORES) await tx.objectStore(name).clear()
    for (const img of data.images) await tx.objectStore('images').put(img)
    for (const tag of data.tags) await tx.objectStore('tags').put(tag)
    for (const rel of data.imageTags) await tx.objectStore('imageTags').put(rel)
    for (const ev of data.events) await tx.objectStore('events').put(ev)
    for (const s of data.settings) await tx.objectStore('settings').put(s)
    await tx.done
    emitLibraryReloaded({ source: 'backup-restore' })
  },
}
