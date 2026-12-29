// 混合媒体流标识：图片沿用数字主键，视频使用 `v:<id>` 字符串键，避免与图片 id 冲突。
// 事件/标签等主库关联字段（imageId）对视频同样存储该键，实现共享画像与回收站/删除联动。

export const VIDEO_KEY_PREFIX = 'v:'

export function videoFeedKey(id) {
  return `${VIDEO_KEY_PREFIX}${id}`
}

export function isVideoFeedKey(key) {
  return typeof key === 'string' && key.startsWith(VIDEO_KEY_PREFIX)
}

export function videoIdFromFeedKey(key) {
  if (!isVideoFeedKey(key)) return null
  const id = Number(key.slice(VIDEO_KEY_PREFIX.length))
  return Number.isFinite(id) ? id : null
}

export function mediaTypeOfFeedKey(key) {
  return isVideoFeedKey(key) ? 'video' : 'image'
}
