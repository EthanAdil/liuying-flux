// 运行时与维护领域模块（S7 拆分）：持久化存储状态、旧版派生图升级与每日维护任务。

import { ref } from 'vue'
import { db, EVENT_RETENTION_DAYS } from '@/services/db'
import { DERIVED_VERSION, upgradeImageAssets } from '@/services/importer'
import {
  pruneOrphanFiles,
  requestPersistentStorage,
  storagePersisted,
} from '@/services/storage'
import { assetPathsOf, mediaOf } from '@/services/media/registry'

const MAINTENANCE_INTERVAL_MS = 24 * 60 * 60 * 1000

export function createRuntimeDomain({ images, loading } = {}) {
  const persistState = ref('unknown') // unknown | granted | denied | unsupported
  let persistTried = false
  let upgradePromise = null
  let maintenancePromise = null

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  /** 申请持久化存储，降低 Chrome 自动清理数据的概率 */
  async function ensurePersistentStorage(force = false) {
    if (persistTried && !force) return persistState.value
    persistTried = true
    if (!navigator.storage?.persist) {
      persistState.value = 'unsupported'
      return persistState.value
    }
    const result = await requestPersistentStorage()
    persistState.value = !result.supported ? 'unsupported' : result.persisted ? 'granted' : 'denied'
    return persistState.value
  }

  /** 刷新持久化状态（设置页打开时同步真实状态） */
  async function refreshPersistState() {
    if (!navigator.storage?.persist) {
      persistState.value = 'unsupported'
      return persistState.value
    }
    if (await storagePersisted()) persistState.value = 'granted'
    else if (persistState.value !== 'denied') persistState.value = 'unknown'
    return persistState.value
  }

  /**
   * 后台升级旧版派生图：逐张读取 OPFS 原图重新生成高画质缩略图并修正真实尺寸。
   * 导入进行中时自动让路；原图缺失或解码失败则标记版本，避免每次启动反复重试。
   */
  function upgradeLegacyAssets() {
    if (upgradePromise) return upgradePromise
    upgradePromise = (async () => {
      const pending = (images?.value || []).filter(
        (img) =>
          mediaOf(img).type === 'image' &&
          (img.derivedVersion || 1) < DERIVED_VERSION &&
          img.fileHandle,
      )
      for (const img of pending) {
        while (loading?.value) await sleep(300)
        try {
          const patch = await upgradeImageAssets(img)
          if (!patch) continue
          const row = await db.getImage(img.id)
          if (!row) continue
          Object.assign(row, patch)
          await db.putImage(row)
          const live = images.value.find((i) => i.id === img.id)
          if (live) Object.assign(live, patch)
        } catch {
          const live = images.value.find((i) => i.id === img.id)
          if (live) live.derivedVersion = DERIVED_VERSION
          try {
            const row = await db.getImage(img.id)
            if (row) {
              row.derivedVersion = DERIVED_VERSION
              await db.putImage(row)
            }
          } catch {
            /* 数据库暂不可用时保持原状 */
          }
        }
        await sleep(80)
      }
    })()
      .catch(() => undefined)
      .finally(() => {
        upgradePromise = null
      })
    return upgradePromise
  }

  /**
   * 后台维护（每天最多一次）：清理过期 view/skip 事件，并回收 OPFS 孤儿文件。
   * 孤儿回收跳过 24 小时内的新文件，避免误删导入中或其它标签页尚未写库的文件。
   */
  function runMaintenance() {
    if (maintenancePromise) return maintenancePromise
    maintenancePromise = (async () => {
      const now = Date.now()
      const last = await db.getSetting('maintenance.lastRunAt')
      if (typeof last === 'number' && now - last < MAINTENANCE_INTERVAL_MS) return
      await db.pruneOldViewEvents(now - EVENT_RETENTION_DAYS * 86400000)
      const all = await db.allImages()
      const referenced = new Set()
      for (const img of all) {
        for (const path of assetPathsOf(img)) referenced.add(path)
      }
      await pruneOrphanFiles(referenced, { minAgeMs: 24 * 3600 * 1000, now })
      await db.setSetting('maintenance.lastRunAt', now)
    })()
      .catch(() => undefined)
      .finally(() => {
        maintenancePromise = null
      })
    return maintenancePromise
  }

  return {
    persistState,
    ensurePersistentStorage,
    refreshPersistState,
    upgradeLegacyAssets,
    runMaintenance,
  }
}
