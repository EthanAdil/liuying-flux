// 视频模块独立常量：数据库、OPFS 目录、容量策略与导入约束。
// 与图片模块使用完全独立的命名空间，避免影响既有图片数据结构与查询。

export const VIDEO_MEDIA_TYPE = 'video'

/** 独立 IndexedDB：不占用主库 dilidili，避免改变既有 images 表查询结果与版本迁移 */
export const VIDEO_DB_NAME = 'dilidili-videos'
export const VIDEO_DB_VERSION = 1
export const VIDEO_STORE = 'videos'

/** 独立 OPFS 子目录：不与 images 目录混用，避免被图片孤儿回收误删 */
export const VIDEO_OPFS_DIR = 'videos'

/** 方案 M0 #3：单文件 200 MB 硬上限 */
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024
/** 视频总占用软上限默认值（可在视频页调整，仅提示不自动删除） */
export const DEFAULT_SOFT_LIMIT_BYTES = 2 * 1024 * 1024 * 1024
export const SOFT_LIMIT_STORAGE_KEY = 'flux.video.softLimitBytes'
/** 导入前至少保留的浏览器可用空间 */
export const MIN_FREE_BYTES = 30 * 1024 * 1024

/** 封面抓帧：约 10% 时长处取帧，长边最大 2160（4K 内不缩尺寸），WebP 质量 0.94 */
export const POSTER_SEEK_RATIO = 0.1
export const POSTER_MAX_EDGE = 2160
export const POSTER_QUALITY = 0.94
export const PROBE_TIMEOUT_MS = 15000

/** 文件选择器约束：主入口 video/*（移动端直达视频选择器），文件入口显式限定扩展名 */
export const VIDEO_ACCEPT = 'video/*'
export const VIDEO_FILE_ACCEPT =
  '.mp4,.m4v,.webm,.mov,.ogv,.ogg,video/mp4,video/webm,video/quicktime,video/ogg'
