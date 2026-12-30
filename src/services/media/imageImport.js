// 图片导入策略：只实现图片差异步骤（同哈希资产复用、派生图/元数据生成、旧图升级），
// 通用流程（校验、配额、哈希、取消、写库、失败回收）由导入管线统一负责。

import { generateCaption, readTakenAt } from '@/services/captioner'
import {
  dominantColor,
  makeDerivatives,
  readFile,
  writeFile,
} from '@/services/storage'
import {
  DERIVATIVE_SPECS,
  DERIVED_VERSION,
  imageExtensionOfMime,
  imagePathsOfHash,
  isHeicFile,
  normalizeImageMime,
} from './image'

export const HEIC_UNSUPPORTED_MESSAGE = '暂不支持 HEIC / HEIF，请转换为 JPG / PNG 后导入'

/** 查找可复用的同哈希图片资源；确认原图与派生图都仍在 OPFS 才复用 */
async function findReusableAsset(images) {
  for (const img of images || []) {
    if (!img?.fileHandle || !img.thumbSmall || !img.thumbMedium) continue
    if (!img.width || !img.height) continue
    try {
      await Promise.all([
        readFile(img.fileHandle),
        readFile(img.thumbSmall),
        readFile(img.thumbMedium),
      ])
      return img
    } catch {
      /* 资源缺失时继续尝试其他同哈希记录或走完整导入流程 */
    }
  }
  return null
}

/** 重复导入且 OPFS 资产仍可用时，复用同哈希资源，仅新增一条标记为重复的记录 */
async function reuseDuplicate({ file, hash, existing }) {
  const source = await findReusableAsset(existing)
  if (!source) return null
  const captionCandidate = source.captionCandidate ?? ''
  return {
    hash,
    mime: source.mime || normalizeImageMime(file),
    width: source.width,
    height: source.height,
    size: file.size ?? source.size ?? 0,
    originalName: file.name,
    fileHandle: source.fileHandle,
    thumbSmall: source.thumbSmall,
    thumbMedium: source.thumbMedium,
    derivedVersion: source.derivedVersion || 1,
    caption: '',
    captionCandidate,
    captionSource: source.captionSource ?? '',
    captionStatus: captionCandidate ? 'candidate' : 'empty',
    dominantColor: source.dominantColor || '#888888',
    sourceUrl: '',
    isFavorite: 0,
    isDeleted: 0,
    isDuplicate: 1,
    duplicateOf: source.duplicateOf || source.id || null,
    viewCount: 0,
    lastViewedAt: 0,
    takenAt: source.takenAt ?? null,
    importedAt: Date.now(),
  }
}

/** 生成图片派生图、写入 OPFS 并抽取候选配文/主色/拍摄时间；失败由管线统一回收已写文件 */
async function createAssets(ctx) {
  const { file, hash, existing, duplicate, hooks, written } = ctx
  const { onStage, shouldStop } = hooks
  const mime = normalizeImageMime(file)
  const blob = new Blob([file], { type: mime })
  onStage?.('derive', 0)
  // 以原图为唯一来源一次生成派生图，并记录真实像素尺寸（旧版误记了压缩后的尺寸）
  let derived
  try {
    derived = await makeDerivatives(blob, DERIVATIVE_SPECS)
  } catch (err) {
    if (isHeicFile(file)) throw new Error(HEIC_UNSUPPORTED_MESSAGE, { cause: err })
    throw err
  }
  if (shouldStop?.()) return { cancelled: true }

  const { base, small: smallPath, medium: mediumPath } = imagePathsOfHash(hash)
  const originalPath = `${base}.${imageExtensionOfMime(mime)}`

  onStage?.('write', 0)
  await writeFile(originalPath, blob)
  written.push(originalPath)
  onStage?.('write', 0.35)
  await writeFile(smallPath, derived.small.blob)
  written.push(smallPath)
  onStage?.('write', 0.65)
  await writeFile(mediumPath, derived.medium.blob)
  written.push(mediumPath)
  onStage?.('meta', 0.9)

  const candidate = await generateCaption(blob, file.name)
  const color = await dominantColor(derived.small.blob)

  return {
    record: {
      hash,
      mime,
      width: derived.width,
      height: derived.height,
      size: file.size,
      originalName: file.name,
      fileHandle: originalPath,
      thumbSmall: smallPath,
      thumbMedium: mediumPath,
      derivedVersion: DERIVED_VERSION,
      caption: '',
      captionCandidate: candidate?.text ?? '',
      captionSource: candidate?.source ?? '',
      captionStatus: candidate ? 'candidate' : 'empty',
      dominantColor: color,
      sourceUrl: '',
      isFavorite: 0,
      isDeleted: 0,
      isDuplicate: duplicate ? 1 : 0,
      duplicateOf: duplicate ? existing[0]?.duplicateOf || existing[0]?.id || null : null,
      viewCount: 0,
      lastViewedAt: 0,
      takenAt: await readTakenAt(blob),
      importedAt: Date.now(),
    },
    bytesWritten: blob.size + derived.small.blob.size + derived.medium.blob.size,
  }
}

/**
 * 旧版导入的图片：派生图经过多代有损压缩（先压到 1600 再压到 320/1080），
 * 且元数据记录的是压缩后的尺寸，导致展示发虚、网格缩略图模糊。
 * 这里按 OPFS 中的原图重新生成高画质派生图并修正真实尺寸。
 */
export async function upgradeImageAssets(image) {
  if (!image?.fileHandle) return null
  const original = await readFile(image.fileHandle)
  const derived = await makeDerivatives(original, DERIVATIVE_SPECS)
  const fallback = image.hash ? imagePathsOfHash(image.hash) : null
  const smallPath = image.thumbSmall || fallback?.small
  const mediumPath = image.thumbMedium || fallback?.medium
  if (!smallPath || !mediumPath) return null
  await writeFile(smallPath, derived.small.blob)
  await writeFile(mediumPath, derived.medium.blob)
  return {
    width: derived.width,
    height: derived.height,
    thumbSmall: smallPath,
    thumbMedium: mediumPath,
    derivedVersion: DERIVED_VERSION,
  }
}

export const IMAGE_IMPORT_STRATEGY = {
  reuseDuplicate,
  createAssets,
  upgradeAssets: upgradeImageAssets,
}
