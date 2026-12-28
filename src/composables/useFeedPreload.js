/** 读取设备内存档位（Chrome 提供 deviceMemory，其它浏览器按 4GB 中等档处理） */
export function getDeviceMemory() {
  if (typeof navigator === 'undefined') return 4
  const mem = Number(navigator.deviceMemory)
  return Number.isFinite(mem) && mem > 0 ? mem : 4
}

/**
 * 根据设备内存与图片像素量决定相邻预加载路径，控制同时解码的大图数量：
 * - 高内存（≥8GB）：下一张/上一张原图 + 相邻中图
 * - 中内存（4~7GB）：下一张原图（不超过 12MP）+ 相邻中图
 * - 低内存（≤4GB）：不预加载相邻原图，仅预热中图（当前图仍原图直出）
 */
export function buildPreloadPaths({
  activeIndex,
  feedIds,
  imagesById,
  deviceMemory = 4,
  maxPixels = 12 * 1024 * 1024,
} = {}) {
  if (activeIndex == null || activeIndex < 0 || !Array.isArray(feedIds)) return []
  const pick = (i) => {
    const id = feedIds[i]
    if (id === undefined) return null
    return imagesById?.get?.(id) || null
  }
  const next = pick(activeIndex + 1)
  const next2 = pick(activeIndex + 2)
  const prev = pick(activeIndex - 1)

  const lowMemory = deviceMemory > 0 && deviceMemory <= 4
  const highMemory = deviceMemory >= 8
  const canOriginal = (img) => {
    if (!img || lowMemory) return false
    const pixels = (img.width || 0) * (img.height || 0)
    if (!pixels) return false
    if (!highMemory && pixels > maxPixels) return false
    return true
  }

  const out = []
  if (next) {
    if (canOriginal(next)) out.push(next.fileHandle || next.thumbMedium)
    if (next.thumbMedium) out.push(next.thumbMedium)
  }
  if (next2?.thumbMedium) out.push(next2.thumbMedium)
  if (prev) {
    if (highMemory) out.push(prev.fileHandle || prev.thumbMedium)
    if (prev.thumbMedium) out.push(prev.thumbMedium)
  }
  return Array.from(new Set(out.filter(Boolean)))
}
