/**
 * 发现图库元数据新鲜度判定（前端陈旧标记与 CI 告警共用口径）。
 * 元数据由 GitHub Actions 低频抓取；抓取失败时沿用上次 gallery.json，
 * 因此需在页面与 CI 中明确提示「可能过时」，避免误以为实时图库。
 */
export const GALLERY_STALE_DAYS = 7
const DAY_MS = 24 * 60 * 60 * 1000

export function getGalleryFreshness(fetchedAt, now = new Date(), staleDays = GALLERY_STALE_DAYS) {
  const threshold = Number.isFinite(staleDays) && staleDays > 0 ? staleDays : GALLERY_STALE_DAYS
  const ts = typeof fetchedAt === 'string' ? Date.parse(fetchedAt) : NaN
  if (!Number.isFinite(ts)) return { valid: false, ageDays: null, stale: true }
  const diff = now.getTime() - ts
  const ageDays = Number.isFinite(diff) && diff > 0 ? Math.floor(diff / DAY_MS) : 0
  return { valid: true, ageDays, stale: ageDays >= threshold }
}

export function formatGalleryDate(fetchedAt) {
  const d = new Date(fetchedAt)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('zh-CN')
}

export function formatGalleryFreshnessNotice(fetchedAt, now = new Date(), staleDays = GALLERY_STALE_DAYS) {
  const threshold = Number.isFinite(staleDays) && staleDays > 0 ? staleDays : GALLERY_STALE_DAYS
  const f = getGalleryFreshness(fetchedAt, now, threshold)
  if (!f.valid) {
    return `发现图库元数据缺少有效 fetchedAt 日期（超过 ${threshold} 天阈值视为过时），页面将提示数据可能过时`
  }
  if (!f.stale) return ''
  return `发现图库元数据更新于 ${formatGalleryDate(fetchedAt)}（已 ${f.ageDays} 天，超过 ${threshold} 天阈值），页面将提示数据可能过时`
}
