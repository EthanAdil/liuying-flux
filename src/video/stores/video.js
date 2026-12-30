import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { DEFAULT_SOFT_LIMIT_BYTES, SOFT_LIMIT_STORAGE_KEY } from '../constants'
import {
  registerVideoMedia,
  videoAssetPaths,
  videoExtensionOfMime,
  videoPathsOfHash,
  videoUsageBytes,
} from '../media/videoMedia'
import { checkVideoDuplicates, importVideoFiles } from '../services/videoImporter'
import { videoRepo } from '../services/videoRepo'
import { deleteVideoFile, readVideoFile, writeVideoFile } from '../services/videoStorage'
import { transcodeVideoToWebm } from '../services/videoTranscode'
import { sha256File } from '@/services/storage'
import { updateImageTags, updateImageTagsBatch, updateIndex } from '@/services/search'
import { subscribeDomainEvent } from '@/services/events/domainEvents'
import { startTabSync } from '@/services/events/tabSync'
import { withWriteLock, WRITE_LOCKS } from '@/services/events/criticalSection'
import { eventRepo } from '@/repositories/eventRepo'
import { mediaRepo } from '@/repositories/mediaRepo'
import { tagRepo } from '@/repositories/tagRepo'
import { videoFeedKey } from '@/services/media/feedKeys'

// 仅加载视频模块时注册 video 描述符，避免影响图片模块与既有测试基线
registerVideoMedia()

function readSoftLimit() {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_SOFT_LIMIT_BYTES
    const raw = Number(localStorage.getItem(SOFT_LIMIT_STORAGE_KEY))
    if (Number.isFinite(raw) && raw > 0) return raw
  } catch {
    /* 隐私模式或存储不可用时使用默认上限 */
  }
  return DEFAULT_SOFT_LIMIT_BYTES
}

/** 视频记录映射为检索镜像文档（id 使用 v:<id> 键；候选配文不入检索） */
function searchDocOf(rec) {
  return {
    id: videoFeedKey(rec.id),
    caption: rec.caption || '',
    originalName: rec.originalName || '',
    isDeleted: rec.isDeleted ? 1 : 0,
    isFavorite: rec.isFavorite ? 1 : 0,
    importedAt: rec.importedAt || 0,
    sourceUrl: rec.sourceUrl || '',
  }
}

/**
 * 视频模块独立状态节点（Pinia id: video）。
 * 数据仍保存在独立视频库；标签/事件/收藏信号通过主库共享，用于混合推荐。
 */
export const useVideoStore = defineStore('video', () => {
  const records = ref([])
  const initialized = ref(false)
  const loading = ref(false)
  // 导入状态：null | { phase: 'check' | 'import', index, total, name, stage, stageProgress, percent, imported, ... }
  const importState = ref(null)
  const importCancelling = ref(false)
  const importResult = ref(null)
  const softLimitBytes = ref(readSoftLimit())
  const compressingId = ref(null)
  let initPromise = null
  let cancelRequested = false
  let crossTabSetup = false
  let _crossTabUnsub = null

  const videos = computed(() =>
    records.value
      .filter((v) => !v.isDeleted)
      .sort((a, b) => (b.importedAt || 0) - (a.importedAt || 0)),
  )
  const trash = computed(() =>
    records.value
      .filter((v) => v.isDeleted)
      .sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0)),
  )
  const favoriteCount = computed(() => videos.value.filter((v) => v.isFavorite).length)
  const totalBytes = computed(() => videoUsageBytes(records.value))
  const usageRatio = computed(() =>
    softLimitBytes.value > 0 ? totalBytes.value / softLimitBytes.value : 0,
  )
  const capacityLevel = computed(() => {
    if (usageRatio.value >= 1) return 'over'
    if (usageRatio.value >= 0.8) return 'near'
    return 'ok'
  })
  const importing = computed(() => {
    const phase = importState.value?.phase
    return phase === 'check' || phase === 'import'
  })
  const progressPct = computed(() => {
    if (!importState.value?.total) return 0
    if (typeof importState.value.percent === 'number') {
      return Math.min(100, Math.round(importState.value.percent))
    }
    return Math.min(100, Math.round((importState.value.index / importState.value.total) * 100))
  })

  /** 跨标签页同步：远端视频变更或备份恢复后刷新视频库（按需读仓储，事件丢失可手动刷新兜底） */
  function setupVideoCrossTab() {
    if (crossTabSetup) return
    crossTabSetup = true
    startTabSync()
    _crossTabUnsub = subscribeDomainEvent('*', (ev) => {
      if (!ev?.remote) return
      if (ev.type === 'library:reloaded' || (ev.type === 'media:changed' && ev.mediaType === 'video')) {
        loadVideos().catch(() => undefined)
      }
    })
  }

  async function initialize() {
    if (initialized.value) return
    if (initPromise) return initPromise
    initPromise = (async () => {
      await loadVideos()
      setupVideoCrossTab()
      initialized.value = true
    })()
    try {
      await initPromise
    } finally {
      initPromise = null
    }
  }

  async function syncSearchDocs(list = records.value) {
    try {
      for (const rec of list) await updateIndex(searchDocOf(rec))
    } catch {
      /* 检索投影失败不影响视频库主流程，后续重建索引即可恢复 */
    }
  }

  async function loadVideos() {
    records.value = await videoRepo.allVideos()
    await syncSearchDocs(records.value)
  }

  /** 导入前重复校验（与图片流程一致：先校验、命中重复返回确认信息） */
  async function checkVideos(files, hooks = {}) {
    const list = Array.from(files || [])
    if (!list.length || importing.value) return null
    importResult.value = null
    cancelRequested = false
    importCancelling.value = false
    importState.value = {
      phase: 'check',
      index: 0,
      total: list.length,
      name: '',
      imported: 0,
      duplicated: 0,
      duplicateImported: 0,
      failed: 0,
      stage: 'check',
      stageProgress: 0,
      percent: 0,
    }
    try {
      return await checkVideoDuplicates(list, {
        onProgress: (p) => {
          importState.value = { ...p, phase: 'check' }
          hooks.onProgress?.(p)
        },
        shouldStop: () => cancelRequested || !!hooks.shouldStop?.(),
      })
    } finally {
      importState.value = null
      importCancelling.value = false
      cancelRequested = false
    }
  }

  /** 执行视频导入：状态与进度统一收口到 store，完成后刷新列表与容量占用 */
  async function importVideos(files, { hashes = [], allowDuplicates = false, onProgress } = {}) {
    const list = Array.from(files || [])
    if (!list.length || importing.value) return null
    cancelRequested = false
    importCancelling.value = false
    importState.value = {
      phase: 'import',
      index: 0,
      total: list.length,
      name: '',
      imported: 0,
      duplicated: 0,
      duplicateImported: 0,
      failed: 0,
      stage: 'hash',
      stageProgress: 0,
      percent: 0,
    }
    loading.value = true
    try {
      const result = await withWriteLock(WRITE_LOCKS.VIDEO_IMPORT, async () => {
        const imported = await importVideoFiles(list, {
          hashes,
          allowDuplicates,
          softLimitBytes: softLimitBytes.value,
          onProgress: (p) => {
            importState.value = { ...p, phase: 'import' }
            onProgress?.(p)
          },
          shouldStop: () => cancelRequested,
        })
        importResult.value = { ...imported, total: list.length }
        await loadVideos()
        return imported
      })
      return result
    } finally {
      loading.value = false
      importState.value = null
      importCancelling.value = false
      cancelRequested = false
    }
  }

  function cancelImport() {
    if (!importing.value) return
    cancelRequested = true
    importCancelling.value = true
  }

  function clearImportResult() {
    importResult.value = null
  }

  /** 调整视频总占用软上限（仅提醒不自动删除；0 或非法值恢复默认） */
  function setSoftLimit(bytes) {
    const value = Math.round(Number(bytes) || 0)
    softLimitBytes.value = value > 0 ? value : DEFAULT_SOFT_LIMIT_BYTES
    try {
      localStorage.setItem(SOFT_LIMIT_STORAGE_KEY, String(softLimitBytes.value))
    } catch {
      /* 忽略隐私模式下的存储失败 */
    }
    return softLimitBytes.value
  }

  /** 喜欢/取消喜欢：同步写入主库 like 事件（首次喜欢），参与共享标签/内容画像 */
  async function toggleFavorite(id) {
    const rec = records.value.find((v) => v.id === id)
    if (!rec) return null
    const before = rec.isFavorite ? 1 : 0
    const next = before ? 0 : 1
    rec.isFavorite = next
    try {
      await videoRepo.putVideo({ ...rec })
      await syncSearchDocs([rec])
      if (next === 1) {
        await eventRepo
          .addEvent({
            imageId: videoFeedKey(id),
            mediaType: 'video',
            type: 'like',
            createdAt: Date.now(),
          })
          .catch(() => undefined)
      }
      return next
    } catch (e) {
      rec.isFavorite = before
      throw e
    }
  }

  async function saveCaption(id, text) {
    const rec = records.value.find((v) => v.id === id)
    if (!rec) return
    const trimmed = String(text || '').trim()
    const next = {
      ...rec,
      caption: trimmed,
      captionStatus: rec.captionStatus === 'candidate' ? 'confirmed' : 'manual',
    }
    await videoRepo.putVideo(next)
    await loadVideos()
  }

  async function saveSource(id, sourceUrl) {
    const rec = records.value.find((v) => v.id === id)
    if (!rec) return
    const next = { ...rec, sourceUrl: String(sourceUrl || '').trim() }
    await videoRepo.putVideo(next)
    await loadVideos()
  }

  /** 读取视频在主库共享标签表中的标签 id 列表（imageId 使用 `v:<id>` 键） */
  async function tagsForVideo(id) {
    return tagRepo.tagsOfImage(videoFeedKey(id))
  }

  async function setVideoTags(id, tagIds) {
    await tagRepo.setImageTags(videoFeedKey(id), tagIds)
    try {
      await updateImageTags(videoFeedKey(id), tagIds)
    } catch {
      /* 标签索引同步失败不阻塞标签保存 */
    }
  }

  /** 批量添加/移除同一标签：单事务写入主库共享标签表并增量刷新检索索引 */
  async function applyTagMany(ids, tagId, add) {
    const keys = (ids || []).map((id) => videoFeedKey(id))
    if (!keys.length) return 0
    const changes = await tagRepo.setImageTagsBatch(keys, tagId, add)
    await updateImageTagsBatch(changes).catch(() => undefined)
    return changes.length
  }

  /** 批量收藏/取消收藏：单次刷新列表与索引，首次喜欢写入 like 事件 */
  async function setFavoriteMany(ids, value) {
    const target = new Set(ids || [])
    const flag = value ? 1 : 0
    const changed = []
    for (const rec of records.value) {
      if (!target.has(rec.id) || (rec.isFavorite ? 1 : 0) === flag) continue
      const next = { ...rec, isFavorite: flag }
      await videoRepo.putVideo(next)
      rec.isFavorite = flag
      if (flag === 1) {
        await eventRepo
          .addEvent({
            imageId: videoFeedKey(rec.id),
            mediaType: 'video',
            type: 'like',
            createdAt: Date.now(),
          })
          .catch(() => undefined)
      }
      changed.push(next)
    }
    if (changed.length) await syncSearchDocs(changed)
    return changed.length
  }

  async function softDeleteMany(ids) {
    const target = new Set(ids || [])
    const now = Date.now()
    const changed = []
    for (const rec of records.value) {
      if (!target.has(rec.id) || rec.isDeleted) continue
      const next = { ...rec, isDeleted: 1, deletedAt: now }
      await videoRepo.putVideo(next)
      changed.push(next)
    }
    if (changed.length) {
      await syncSearchDocs(changed)
      await loadVideos()
    }
    return changed.length
  }

  function softDelete(id) {
    return softDeleteMany([id])
  }

  async function restoreMany(ids) {
    const target = new Set(ids || [])
    const changed = []
    for (const rec of records.value) {
      if (!target.has(rec.id) || !rec.isDeleted) continue
      const next = { ...rec, isDeleted: 0 }
      delete next.deletedAt
      await videoRepo.putVideo(next)
      changed.push(next)
    }
    if (changed.length) {
      await syncSearchDocs(changed)
      await loadVideos()
    }
    return changed.length
  }

  function restore(id) {
    return restoreMany([id])
  }

  /**
   * 彻底删除（单条或批量）：先删视频记录与主库共享标签/事件关联，
   * 再一次清理不再被任何视频引用的 OPFS 文件并刷新列表。
   */
  async function purgeMany(ids) {
    const list = Array.from(new Set(ids || []))
    if (!list.length) return 0
    return withWriteLock(WRITE_LOCKS.MEDIA_BATCH, async () => {
      const removed = []
      for (const id of list) {
        const rec = records.value.find((v) => v.id === id) || (await videoRepo.getVideo(id))
        if (!rec) continue
        await videoRepo.deleteVideo(id)
        await mediaRepo.deleteMediaRelations(videoFeedKey(id)).catch(() => undefined)
        removed.push(rec)
      }
      if (!removed.length) return 0
      const remaining = await videoRepo.allVideos()
      const referenced = new Set()
      for (const row of remaining) {
        for (const path of videoAssetPaths(row)) referenced.add(path)
      }
      for (const rec of removed) {
        for (const path of videoAssetPaths(rec)) {
          if (!referenced.has(path)) await deleteVideoFile(path)
        }
        await updateImageTags(videoFeedKey(rec.id), []).catch(() => undefined)
      }
      records.value = remaining
      await syncSearchDocs(remaining)
      return removed.length
    })
  }

  function purge(id) {
    return purgeMany([id])
  }

  /**
   * 浏览器端转码压缩：重新编码为 WebM 并替换原文件，保留封面；体积未减小时不改动原视频。
   * @returns {{cancelled?: boolean, compressed?: boolean, before?: number, after?: number, savedBytes?: number}}
   */
  async function compressVideo(id, { maxEdge = 4320, onProgress, shouldCancel } = {}) {
    if (compressingId.value != null) throw new Error('已有视频正在压缩，请稍候')
    const rec = records.value.find((v) => v.id === id)
    if (!rec || !rec.fileHandle) throw new Error('视频不存在或缺少原文件')
    compressingId.value = id
    try {
      const original = await readVideoFile(rec.fileHandle)
      const out = await transcodeVideoToWebm(original, { maxEdge, onProgress, shouldCancel })
      if (out?.cancelled) return { cancelled: true }
      if (!out?.blob) throw new Error('转码失败：未生成有效视频数据')
      if (out.blob.size >= (rec.size || 0)) {
        return { compressed: false, before: rec.size || 0, after: out.blob.size }
      }
      const newHash = await sha256File(out.blob)
      const { base } = videoPathsOfHash(newHash)
      const newMime = out.mime || 'video/webm'
      const newPath = `${base}.${videoExtensionOfMime(newMime)}`
      await writeVideoFile(newPath, out.blob)
      try {
        const updated = {
          ...rec,
          hash: newHash,
          mime: newMime,
          size: out.blob.size,
          width: out.width || rec.width || 0,
          height: out.height || rec.height || 0,
          durationMs: out.durationMs || rec.durationMs || 0,
          fileHandle: newPath,
          compressedAt: Date.now(),
          compressedFromSize: rec.size || 0,
          isDuplicate: 0,
          duplicateOf: null,
        }
        await videoRepo.putVideo(updated)
        const remaining = await videoRepo.allVideos()
        const referenced = new Set()
        for (const row of remaining) {
          for (const path of videoAssetPaths(row)) referenced.add(path)
        }
        // 清理被替换的旧原文件（封面保留）；若仍有重复记录引用旧文件则保留
        for (const path of videoAssetPaths(rec)) {
          if (path !== updated.posterPath && !referenced.has(path)) {
            await deleteVideoFile(path).catch(() => undefined)
          }
        }
        records.value = remaining
        return {
          compressed: true,
          before: rec.size || 0,
          after: out.blob.size,
          savedBytes: Math.max(0, (rec.size || 0) - out.blob.size),
        }
      } catch (e) {
        const refs = await videoRepo.getVideosByHash(newHash).catch(() => [])
        if (!refs.length) await deleteVideoFile(newPath).catch(() => undefined)
        throw e
      }
    } finally {
      compressingId.value = null
    }
  }

  return {
    records,
    videos,
    trash,
    initialized,
    loading,
    importState,
    importCancelling,
    importResult,
    softLimitBytes,
    compressingId,
    favoriteCount,
    totalBytes,
    usageRatio,
    capacityLevel,
    importing,
    progressPct,
    initialize,
    loadVideos,
    checkVideos,
    importVideos,
    cancelImport,
    clearImportResult,
    setSoftLimit,
    toggleFavorite,
    saveCaption,
    saveSource,
    tagsForVideo,
    setVideoTags,
    applyTagMany,
    setFavoriteMany,
    softDeleteMany,
    softDelete,
    restoreMany,
    restore,
    purgeMany,
    purge,
    compressVideo,
  }
})
