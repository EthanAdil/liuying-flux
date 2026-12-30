import { mediaRepo } from '../repositories/mediaRepo'
import { deleteFile, sha256File, storageUsage } from './storage'
import { DERIVED_VERSION, isGifFile, isSupportedImage } from './media/image'
import { upgradeImageAssets } from './media/imageImport'
import { mediaForFile } from './media/registry'
import { runPipeline } from './media/pipeline'

export { DERIVED_VERSION, isSupportedImage, upgradeImageAssets }

const MIN_FREE_BYTES = 30 * 1024 * 1024

/**
 * 导入前重复检测：前端分块计算每个待导入文件的内容哈希，
 * 与已完成写入图库的图片记录比对（暂存/失败/未写入完成的文件不参与比对）。
 * 返回与输入文件顺序对齐的 hashes，供后续导入阶段复用，避免重复读取。
 */
export async function checkImportDuplicates(files, hooks = {}) {
  const { onProgress, shouldStop } = hooks
  const list = Array.from(files || [])
  const existingByHash = new Map()
  for (const img of await mediaRepo.allImages()) {
    if (img?.hash && !existingByHash.has(img.hash)) existingByHash.set(img.hash, img)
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
    if (!mediaForFile(file)) continue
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

/** 导入前总占用估算（仅统计当前支持的媒体文件） */
export function estimateImportBytes(files) {
  let sum = 0
  for (const file of Array.from(files || [])) {
    const media = mediaForFile(file)
    if (media) sum += media.estimateBytes(file)
  }
  return Math.round(sum)
}

export async function collectFromDirectory(handle) {
  const out = []
  async function walk(dir, prefix) {
    for await (const [name, entry] of dir.entries()) {
      const path = prefix ? `${prefix}/${name}` : name
      if (entry.kind === 'directory') {
        await walk(entry, path)
      } else {
        const file = await entry.getFile()
        if (mediaForFile(file)) out.push({ file, path })
      }
    }
  }
  await walk(handle, '')
  return out
}

// ---------- 通用导入管线步骤 ----------

async function hashStep(ctx) {
  const { knownHash, onStage, shouldStop } = ctx.hooks
  onStage?.('hash', knownHash ? 1 : 0)
  // 分块流式计算哈希，避免大文件整体读入内存；导入前预检已算过时直接复用
  ctx.hash = knownHash || (await sha256File(ctx.file, { onProgress: (p) => onStage?.('hash', p) }))
  if (shouldStop?.()) return { status: 'cancelled', bytesWritten: 0 }
}

async function duplicateStep(ctx) {
  ctx.existing = await mediaRepo.getImagesByHash(ctx.hash)
  ctx.duplicate = ctx.existing.length > 0
  const { allowDuplicates } = ctx.hooks
  if (ctx.duplicate && !allowDuplicates) return { status: 'duplicate', bytesWritten: 0 }

  if (ctx.duplicate && ctx.media.import?.reuseDuplicate) {
    const record = await ctx.media.import.reuseDuplicate({
      file: ctx.file,
      hash: ctx.hash,
      existing: ctx.existing,
    })
    if (record) {
      ctx.record = record
      ctx.reused = true
    }
  }
}

async function assetsStep(ctx) {
  if (ctx.record) return
  if (!ctx.media.import?.createAssets) throw new Error(`媒体类型 ${ctx.media.type} 未实现导入策略`)
  const res = await ctx.media.import.createAssets(ctx)
  if (res?.cancelled) return { status: 'cancelled', bytesWritten: 0 }
  ctx.record = res.record
  ctx.bytesWritten = res.bytesWritten
}

async function persistStep(ctx) {
  await mediaRepo.addImage(ctx.record)
  ctx.hooks.onStage?.('done', 1)
  return { status: 'ok', duplicate: ctx.duplicate, bytesWritten: ctx.reused ? 0 : ctx.bytesWritten }
}

async function importOne(file, media, hooks) {
  const ctx = {
    file,
    media,
    hooks,
    hash: '',
    existing: [],
    duplicate: false,
    record: null,
    written: [],
    bytesWritten: 0,
    reused: false,
  }
  try {
    return await runPipeline([hashStep, duplicateStep, assetsStep, persistStep], ctx)
  } catch (err) {
    // 写库失败或中途异常时回收已写入的派生文件，避免留下孤儿文件；
    // 若已有同 hash 记录或并发导入写入，则保留共用文件，避免误删其他记录的数据
    if (ctx.written.length) {
      const refs = await mediaRepo.getImagesByHash(ctx.hash).catch(() => [])
      if (!refs.length) {
        for (const path of ctx.written) await deleteFile(path)
      }
    }
    throw err
  }
}

export async function importFiles(files, hooks = {}) {
  const { onProgress, shouldStop, hashes = [], allowDuplicates = false } = hooks
  const list = Array.from(files || [])
  const result = {
    imported: 0,
    duplicated: 0,
    duplicateImported: 0,
    failed: 0,
    errors: [],
    cancelled: false,
    bytesImported: 0,
    estimatedBytes: estimateImportBytes(list),
    quotaWarning: false,
    gifNotice: list.some((f) => isGifFile(f)),
  }
  const { quota, usage } = await storageUsage()
  let remaining = quota > 0 ? quota - usage : Number.POSITIVE_INFINITY
  if (Number.isFinite(remaining) && remaining < MIN_FREE_BYTES + result.estimatedBytes) {
    result.quotaWarning = true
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
        name: file.name,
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
    const media = mediaForFile(file)
    if (!media) {
      result.failed++
      result.errors.push(`${file.name}: 不支持的格式`)
      continue
    }
    if (remaining < MIN_FREE_BYTES) {
      result.failed++
      result.errors.push(`${file.name}: 存储空间不足`)
      continue
    }
    try {
      const res = await importOne(file, media, {
        onStage: report,
        shouldStop,
        knownHash: Array.isArray(hashes) ? hashes[i] : '',
        allowDuplicates,
      })
      if (res.status === 'ok') {
        result.imported++
        if (res.duplicate) result.duplicateImported++
        result.bytesImported += res.bytesWritten
        remaining -= res.bytesWritten
      } else if (res.status === 'duplicate') {
        result.duplicated++
      } else if (res.status === 'cancelled') {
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
  return result
}
