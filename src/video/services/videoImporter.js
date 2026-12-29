// 视频导入管线：格式/容量预检 → 内容哈希去重 → 元数据与封面 → 写 OPFS → 写独立视频库。
// 复用通用管线执行器与流式 SHA-256 工具；不触碰图片导入流程与主库 dilidili。

import { runPipeline } from '@/services/media/pipeline'
import { dominantColor, sha256File } from '@/services/storage'
import { MIN_FREE_BYTES } from '../constants'
import {
  captionFromFileName,
  estimateVideoBytes,
  isSupportedVideo,
  normalizeVideoMime,
  validateVideoFile,
  videoAssetPaths,
  videoExtensionOfMime,
  videoPathsOfHash,
  videoUsageBytes,
} from '../media/videoMedia'
import { canPlayVideoMime, probeVideo } from './videoProbe'
import { videoRepo } from './videoRepo'
import {
  deleteVideoFile,
  readVideoFile,
  videoStorageEstimate,
  writeVideoFile,
} from './videoStorage'

export { validateVideoFile }

/** 导入前总占用估算（仅统计受支持的视频文件，用于容量/软上限预检） */
export function estimateVideoImportBytes(files) {
  let sum = 0
  for (const file of Array.from(files || [])) {
    if (isSupportedVideo(file)) sum += estimateVideoBytes(file)
  }
  return Math.round(sum)
}

/**
 * 导入前重复检测：前端分块计算待导入视频的内容哈希，
 * 与已完成写入视频库的记录比对（仅统计已落库记录），返回与输入顺序对齐的 hashes。
 */
export async function checkVideoDuplicates(files, hooks = {}) {
  const { onProgress, shouldStop } = hooks
  const list = Array.from(files || [])
  const existingByHash = new Map()
  for (const rec of await videoRepo.allVideos()) {
    if (rec?.hash && !existingByHash.has(rec.hash)) existingByHash.set(rec.hash, rec)
  }
  const hashes = new Array(list.length).fill('')
  const duplicates = []
  let cancelled = false
  const total = list.length

  for (let i = 0; i < total; i++) {
    const file = list[i]
    if (shouldStop?.()) {
      cancelled = true
      break
    }
    if (!file || !validateVideoFile(file).ok) continue
    const report = (stageProgress) => {
      onProgress?.({
        index: i + 1,
        total,
        name: file.name,
        stage: 'check',
        stageProgress,
        percent: total ? Math.min(100, ((i + Math.min(1, stageProgress)) / total) * 100) : 0,
      })
    }
    report(0)
    try {
      const hash = await sha256File(file, { onProgress: (p) => report(p) })
      if (shouldStop?.()) {
        cancelled = true
        break
      }
      hashes[i] = hash
      const hit = existingByHash.get(hash)
      if (hit) {
        duplicates.push({
          index: i,
          name: file.name,
          hash,
          existingId: hit.id ?? null,
          existingName: hit.originalName || '',
        })
      }
    } catch {
      // 哈希失败不纳入重复结果，导入阶段会重新计算并给出对应错误
      report(1)
    }
  }
  return { cancelled, hashes, duplicates }
}

// ---------- 导入管线步骤 ----------

async function hashStep(ctx) {
  const { knownHash, onStage, shouldStop } = ctx.hooks
  onStage?.('hash', knownHash ? 1 : 0)
  ctx.hash = knownHash || (await sha256File(ctx.file, { onProgress: (p) => onStage?.('hash', p) }))
  if (shouldStop?.()) return { status: 'cancelled', bytesWritten: 0 }
}

/** 查找可复用的同哈希文件；确认原文件仍在 OPFS 才复用，封面缺失时置空 */
async function findReusableVideoAsset(records) {
  for (const rec of records || []) {
    if (!rec?.fileHandle) continue
    try {
      await readVideoFile(rec.fileHandle)
    } catch {
      continue
    }
    let posterPath = ''
    if (rec.posterPath) {
      try {
        await readVideoFile(rec.posterPath)
        posterPath = rec.posterPath
      } catch {
        posterPath = ''
      }
    }
    return { ...rec, posterPath }
  }
  return null
}

async function duplicateStep(ctx) {
  ctx.existing = await videoRepo.getVideosByHash(ctx.hash)
  ctx.duplicate = ctx.existing.length > 0
  const { allowDuplicates } = ctx.hooks
  if (ctx.duplicate && !allowDuplicates) return { status: 'duplicate', bytesWritten: 0 }
  if (ctx.duplicate) {
    const source = await findReusableVideoAsset(ctx.existing)
    if (source) {
      ctx.source = source
      ctx.reused = true
    }
  }
}

async function assetsStep(ctx) {
  const { file, hash, hooks, media } = ctx
  const { onStage, shouldStop } = hooks

  // 重复导入且原文件仍可用：复用同一份 OPFS 文件，不重复占用空间
  if (ctx.source) {
    const source = ctx.source
    const captionCandidate = source.captionCandidate || captionFromFileName(file.name)
    ctx.meta = {
      mime: source.mime || media.mime,
      width: source.width || 0,
      height: source.height || 0,
      durationMs: source.durationMs || 0,
      fileHandle: source.fileHandle,
      posterPath: source.posterPath || '',
      posterStatus: source.posterPath ? source.posterStatus || 'ok' : 'failed',
      captionCandidate,
      dominantColor: source.dominantColor || null,
      reused: true,
    }
    onStage?.('meta', 1)
    return
  }

  onStage?.('probe', 0)
  const probe = await hooks.probe(file, {
    mime: media.mime,
    onStage: () => onStage?.('probe', 0.5),
  })
  if (shouldStop?.()) return { status: 'cancelled', bytesWritten: 0 }
  onStage?.('probe', 1)

  const { base, poster: posterPathHint } = videoPathsOfHash(hash)
  const originalPath = `${base}.${videoExtensionOfMime(media.mime)}`
  let bytesWritten = 0

  onStage?.('write', 0)
  await writeVideoFile(originalPath, file)
  ctx.written.push(originalPath)
  bytesWritten += Number(file.size) || 0
  onStage?.('write', 0.55)

  let posterPath = ''
  if (probe.posterBlob) {
    posterPath = posterPathHint
    await writeVideoFile(posterPath, probe.posterBlob)
    ctx.written.push(posterPath)
    bytesWritten += Number(probe.posterBlob.size) || 0
  }
  if (shouldStop?.()) return { status: 'cancelled', bytesWritten: 0 }
  onStage?.('write', 0.9)
  onStage?.('meta', 1)

  // 封面主色用于推荐的主色相似与明暗节奏（无封面或环境不支持解码时留空）
  let color = null
  if (probe.posterBlob && typeof createImageBitmap === 'function') {
    color = await dominantColor(probe.posterBlob)
  }

  ctx.bytesWritten = bytesWritten
  ctx.meta = {
    mime: media.mime,
    width: probe.width || 0,
    height: probe.height || 0,
    durationMs: probe.durationMs || 0,
    fileHandle: originalPath,
    posterPath,
    posterStatus: probe.posterBlob ? 'ok' : 'failed',
    captionCandidate: captionFromFileName(file.name),
    dominantColor: color,
    reused: false,
  }
}

function buildRecord(ctx) {
  const meta = ctx.meta
  const posterPath = meta.posterPath || ''
  const existingRef = ctx.existing?.[0] || null
  return {
    type: 'video',
    hash: ctx.hash,
    mime: meta.mime || ctx.media.mime,
    width: meta.width || 0,
    height: meta.height || 0,
    durationMs: meta.durationMs || 0,
    size: Number(ctx.file.size) || 0,
    originalName: ctx.file.name || '未命名视频',
    fileHandle: meta.fileHandle,
    posterPath,
    posterStatus: meta.posterStatus || (posterPath ? 'ok' : 'failed'),
    dominantColor: meta.dominantColor || null,
    caption: '',
    captionCandidate: meta.captionCandidate || '',
    captionSource: meta.captionCandidate ? 'filename' : '',
    captionStatus: meta.captionCandidate ? 'candidate' : 'empty',
    isFavorite: 0,
    isDeleted: 0,
    isDuplicate: ctx.duplicate ? 1 : 0,
    duplicateOf: ctx.duplicate ? existingRef?.duplicateOf || existingRef?.id || null : null,
    viewCount: 0,
    lastViewedAt: 0,
    importedAt: Date.now(),
  }
}

async function persistStep(ctx) {
  const record = buildRecord(ctx)
  const id = await videoRepo.addVideo(record)
  ctx.record = { ...record, id }
  ctx.hooks.onStage?.('done', 1)
  return { status: 'ok', duplicate: ctx.duplicate, bytesWritten: ctx.reused ? 0 : ctx.bytesWritten }
}

async function cleanupWritten(ctx) {
  if (!ctx.written.length) return
  const refs = await videoRepo.getVideosByHash(ctx.hash).catch(() => [])
  const referenced = new Set()
  for (const rec of refs) {
    for (const path of videoAssetPaths(rec)) referenced.add(path)
  }
  for (const path of ctx.written) {
    if (referenced.has(path)) continue
    await deleteVideoFile(path).catch(() => undefined)
  }
}

async function importOne(file, media, hooks) {
  const ctx = {
    file,
    media,
    hooks,
    hash: '',
    existing: [],
    duplicate: false,
    source: null,
    meta: null,
    record: null,
    written: [],
    bytesWritten: 0,
    reused: false,
  }
  let result
  try {
    result = await runPipeline([hashStep, duplicateStep, assetsStep, persistStep], ctx)
  } catch (err) {
    // 写库失败或中途异常时回收已写入文件（同哈希已有记录引用则保留，避免误删共用文件）
    await cleanupWritten(ctx)
    throw err
  }
  if (result?.status === 'cancelled' && ctx.written.length) {
    await cleanupWritten(ctx)
  }
  return result
}

export async function importVideoFiles(files, hooks = {}) {
  const {
    onProgress,
    shouldStop,
    hashes = [],
    allowDuplicates = false,
    softLimitBytes = 0,
    canPlay = canPlayVideoMime,
    probe = probeVideo,
  } = hooks
  const list = Array.from(files || [])
  const result = {
    imported: 0,
    duplicated: 0,
    duplicateImported: 0,
    failed: 0,
    errors: [],
    cancelled: false,
    bytesImported: 0,
    estimatedBytes: estimateVideoImportBytes(list),
    quotaWarning: false,
    softLimitWarning: false,
  }

  const { quota, usage } = await videoStorageEstimate()
  let remaining = quota > 0 ? quota - usage : Number.POSITIVE_INFINITY
  if (Number.isFinite(remaining) && remaining < MIN_FREE_BYTES + result.estimatedBytes) {
    result.quotaWarning = true
  }
  const existing = await videoRepo.allVideos()
  const existingBytes = videoUsageBytes(existing)
  if (Number(softLimitBytes) > 0 && existingBytes + result.estimatedBytes > Number(softLimitBytes)) {
    result.softLimitWarning = true
  }

  const total = list.length
  for (let i = 0; i < total; i++) {
    const file = list[i]
    if (shouldStop?.()) {
      result.cancelled = true
      break
    }
    const report = (stage, stageProgress = 0) => {
      onProgress?.({
        index: i + 1,
        total,
        name: file?.name || '',
        imported: result.imported,
        duplicated: result.duplicated,
        duplicateImported: result.duplicateImported,
        failed: result.failed,
        stage,
        stageProgress,
        percent: total ? Math.min(100, ((i + Math.min(1, stageProgress)) / total) * 100) : 0,
      })
    }
    report('hash', 0)

    const validation = validateVideoFile(file)
    if (!validation.ok) {
      result.failed++
      result.errors.push(`${file?.name || '未命名文件'}: ${validation.message}`)
      continue
    }
    const mime = normalizeVideoMime(file)
    const playCheck = typeof canPlay === 'function' ? canPlay(mime) : { ok: true }
    const playable = playCheck && typeof playCheck === 'object' ? playCheck : { ok: !!playCheck }
    if (!playable.ok) {
      result.failed++
      result.errors.push(`${file.name}: 当前浏览器不支持该编码（建议转换为 MP4 H.264 或 WebM VP9 后重试）`)
      continue
    }
    if (Number.isFinite(remaining) && remaining < MIN_FREE_BYTES) {
      result.failed++
      result.errors.push(`${file.name}: 存储空间不足`)
      continue
    }

    try {
      const res = await importOne(
        file,
        { type: 'video', mime },
        {
          onStage: report,
          shouldStop,
          knownHash: Array.isArray(hashes) ? hashes[i] : '',
          allowDuplicates,
          probe,
        },
      )
      if (res?.status === 'ok') {
        result.imported++
        if (res.duplicate) result.duplicateImported++
        result.bytesImported += res.bytesWritten || 0
        if (Number.isFinite(remaining)) remaining -= res.bytesWritten || 0
      } else if (res?.status === 'duplicate') {
        result.duplicated++
      } else if (res?.status === 'cancelled') {
        result.cancelled = true
        break
      } else {
        result.failed++
      }
    } catch (e) {
      result.failed++
      result.errors.push(`${file.name}: ${e instanceof Error ? e.message : '未知错误'}`)
    }
  }

  if (
    Number(softLimitBytes) > 0 &&
    existingBytes + result.bytesImported > Number(softLimitBytes)
  ) {
    result.softLimitWarning = true
  }
  return result
}
