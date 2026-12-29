// 媒体类型注册表：按类型登记描述符与导入策略，供导入、资源路径、备份与渲染按媒体类型解析。
// 旧记录缺少 type 字段时按 image 回退，兼容既有数据。

/**
 * @typedef {Object} MediaDescriptor
 * @property {string} type 媒体类型标识（如 image / video）
 * @property {string} label 界面展示名称
 * @property {string} accept 文件选择器 accept 约束
 * @property {(file: File) => boolean} matches 文件是否属于该媒体类型
 * @property {(file: File) => string} normalizeMime 归一化后的 MIME
 * @property {(file: File) => number} estimateBytes 保守占用估算
 * @property {(record: Object) => string[]} assetPaths 记录在 OPFS 中的资源路径
 * @property {string} renderer 对应渲染器标识
 * @property {{ includeByDefault: boolean }} backup 备份默认范围元数据
 * @property {{ reuseDuplicate?: Function, createAssets?: Function, upgradeAssets?: Function }} [import] 导入策略钩子
 */

import { IMAGE_MEDIA } from './image'
import { IMAGE_IMPORT_STRATEGY } from './imageImport'

const mediaTypes = new Map()

/**
 * 注册媒体描述符；重复注册同类型覆盖（便于测试或扩展替换）。
 * @param {MediaDescriptor} descriptor
 */
export function registerMedia(descriptor) {
  if (!descriptor || typeof descriptor.type !== 'string' || !descriptor.type) {
    throw new Error('媒体描述符缺少有效的 type')
  }
  mediaTypes.set(descriptor.type, descriptor)
  return descriptor
}

export function listMediaTypes() {
  return [...mediaTypes.values()]
}

/** 按记录解析媒体描述符；缺省或未知类型回退为 image，避免旧数据失效 */
export function mediaOf(record) {
  return mediaTypes.get(record?.type || 'image') || mediaTypes.get('image') || null
}

/** 按文件匹配可导入的媒体描述符（无匹配返回 null） */
export function mediaForFile(file) {
  if (!file) return null
  for (const descriptor of mediaTypes.values()) {
    if (descriptor.matches?.(file)) return descriptor
  }
  return null
}

/** 记录在 OPFS 中的全部资源路径，清理/备份/遍历统一经此解析 */
export function assetPathsOf(record) {
  const descriptor = mediaOf(record)
  return descriptor?.assetPaths ? descriptor.assetPaths(record) : []
}

export function acceptOf(type) {
  return mediaTypes.get(type)?.accept || ''
}

registerMedia({ ...IMAGE_MEDIA, import: IMAGE_IMPORT_STRATEGY })
