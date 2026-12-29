// 备份范围策略（策略模式）：仅元数据 / 元数据+图片（默认）/ 元数据+图片+视频。
// 导出逻辑、文件名前缀与设置页选项统一由策略表驱动，避免范围判断散落多处。

export const BACKUP_SCOPES = {
  metadata: {
    key: 'metadata',
    label: '仅元数据',
    includeFiles: false,
    includeVideos: false,
    prefix: 'flux-metadata',
    description:
      '仅导出元数据：图片与视频记录、标签、事件与设置，不含任何文件；本机需已有对应文件才能恢复展示。',
  },
  images: {
    key: 'images',
    label: '元数据 + 图片',
    includeFiles: true,
    includeVideos: false,
    prefix: 'flux-backup',
    description:
      '默认范围：元数据 + 图片原图与缩略图；不包含视频原文件与视频封面（视频记录元数据会随备份保存，恢复后需本机已有视频文件）。',
  },
  all: {
    key: 'all',
    label: '元数据 + 图片 + 视频',
    includeFiles: true,
    includeVideos: true,
    prefix: 'flux-backup-all',
    description:
      '完整范围：元数据 + 图片文件 + 视频原文件与封面；适合换机完整恢复，备份体积可能达数 GB，导出耗时较长。',
  },
}

export const BACKUP_SCOPE_LIST = [BACKUP_SCOPES.metadata, BACKUP_SCOPES.images, BACKUP_SCOPES.all]
export const DEFAULT_BACKUP_SCOPE = 'images'

/** 根据 scope 键或旧版 { includeFiles, includeVideos } 选项解析最终导出范围 */
export function resolveBackupScope(input = {}) {
  if (typeof input === 'string') {
    return BACKUP_SCOPES[input] || BACKUP_SCOPES[DEFAULT_BACKUP_SCOPE]
  }
  const opts = input || {}
  const includeFiles = opts.includeFiles !== false
  const includeVideos = includeFiles && opts.includeVideos === true
  const key = !includeFiles ? 'metadata' : includeVideos ? 'all' : 'images'
  return BACKUP_SCOPES[key]
}

/** 判断某备份范围是否应包含视频文件（默认范围始终排除视频原文件） */
export function scopeIncludesVideoFiles(scopeKey) {
  return resolveBackupScope(scopeKey).includeVideos
}
