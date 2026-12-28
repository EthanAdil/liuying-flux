import { db, getDB } from './db'

// 推荐默认参数（可用 settings 表里 rec.<key> 覆盖，便于后续在设置页调节）
export const DEFAULTS = {
  epsilon: 0.2, // ε-greedy 探索率
  cooldownWindow: 20, // 近期浏览惩罚的viewCount归一化窗口
  maxConsecutiveTag: 3, // 连续同标签上限
  topK: 8, // Softmax 候选池大小
  temperature: 0.5, // Softmax 温度
  halfLifeDays: 7, // 画像时间衰减半衰期
  wAffinity: 1, // 标签亲和度权重
  wContent: 0.6, // 与近期喜欢的内容相似度权重
  wFreshness: 0.4, // 新图加权
  wRecent: 0.8, // 近期浏览惩罚权重
}

// rec.* 覆盖值的安全区间，防止异常配置导致采样退化或卡死
export const BOUNDS = {
  epsilon: [0, 1],
  cooldownWindow: [1, 1000],
  maxConsecutiveTag: [1, 20],
  topK: [1, 100],
  temperature: [0.05, 5],
  halfLifeDays: [0.1, 3650],
  wAffinity: [0, 10],
  wContent: [0, 10],
  wFreshness: [0, 10],
  wRecent: [0, 10],
}

export function clampSettings(raw = {}) {
  const out = { ...DEFAULTS }
  for (const [key, [min, max]] of Object.entries(BOUNDS)) {
    const v = raw[key]
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[key] = Math.min(max, Math.max(min, v))
    }
  }
  return out
}

function shuffle(arr) {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

function softmaxPick(items, temperature) {
  const t = Math.max(0.01, temperature)
  let max = -Infinity
  for (const item of items) {
    if (item.score > max) max = item.score
  }
  const weights = new Array(items.length)
  let total = 0
  for (let i = 0; i < items.length; i++) {
    const w = Math.exp((items[i].score - max) / t)
    weights[i] = w
    total += w
  }
  let r = Math.random() * total
  for (let i = 0; i < items.length; i++) {
    r -= weights[i]
    if (r <= 0) return items[i]
  }
  return items[items.length - 1]
}

export class ShuffleBag {
  constructor(ids, { ordered = false } = {}) {
    this.source = ids
    this.ordered = ordered
    this.bag = []
    this.refill()
  }

  refill() {
    // next() 从尾部 pop；ordered 模式反转，使 source[0] 最先被取到
    this.bag = this.ordered ? [...this.source].reverse() : shuffle(this.source)
  }

  next() {
    if (!this.bag.length) {
      // 保序（个性）模式一轮结束返回 undefined，让调用方重新打分刷新
      if (!this.source.length || this.ordered) return undefined
      this.refill()
    }
    return this.bag.pop()
  }

  updateSource(ids) {
    this.source = ids
    this.refill()
  }

  /** 当前剩余待取顺序（不改变内部状态） */
  remaining() {
    return this.ordered ? [...this.bag].reverse() : [...this.bag]
  }

  /** 仅替换剩余队列，保留 source 以维持本轮进度显示 */
  replaceRemaining(ids) {
    this.bag = this.ordered ? [...ids].reverse() : shuffle(ids)
  }

  /** 剔除已删除图片，保持剩余取用顺序与已展示队列不变 */
  removeDeleted(liveIds) {
    const live = new Set(liveIds)
    this.source = this.source.filter((id) => live.has(id))
    this.bag = this.bag.filter((id) => live.has(id))
  }
}

async function loadSettings() {
  const raw = {}
  const rows = await (await getDB()).getAll('settings')
  for (const row of rows) {
    const key = String(row.key).startsWith('rec.') ? row.key.slice(4) : null
    if (key && key in DEFAULTS && typeof row.value === 'number' && Number.isFinite(row.value)) {
      raw[key] = row.value
    }
  }
  return clampSettings(raw)
}

// 由事件 + 收藏构建标签偏好画像：停留越久越正、skip 为负、like/favorite 强正，随时间衰减
export function buildProfile(events, images, tagsByImage, now, halfLifeDays) {
  const affinity = new Map()
  const add = (tagId, v) => affinity.set(tagId, (affinity.get(tagId) || 0) + v)
  const halfLifeMs = Math.max(1, halfLifeDays) * 86400000

  for (const ev of events) {
    let w
    if (ev.type === 'view') {
      const dwell = ev.dwellMs || 0
      w = dwell >= 5000 ? 1.5 : dwell >= 2000 ? 1 : 0.4
    } else if (ev.type === 'skip') {
      w = -0.6
    } else if (ev.type === 'like' || ev.type === 'favorite') {
      w = 2
    } else {
      continue
    }
    const age = Math.max(0, now - (ev.createdAt || now))
    w *= Math.pow(0.5, age / halfLifeMs)
    const tags = tagsByImage.get(ev.imageId) || []
    if (!tags.length) continue
    for (const t of tags) add(t, w / tags.length)
  }

  // 兜底仅补偿无 like/favorite 事件的历史收藏，避免与事件重复计分
  const likedInEvents = new Set()
  for (const ev of events) {
    if (ev.type === 'like' || ev.type === 'favorite') likedInEvents.add(ev.imageId)
  }
  for (const img of images) {
    if (!img.isFavorite || likedInEvents.has(img.id)) continue
    const tags = tagsByImage.get(img.id) || []
    if (!tags.length) continue
    for (const t of tags) add(t, 1.5 / tags.length)
  }
  return affinity
}

// 近期喜欢的图片标签分布，用于内容相似；优先使用收藏事件时间，无事件的历史收藏回退到最后浏览/导入时间
export function buildLikedTags(events, images, tagsByImage, limit = 12) {
  const likedAt = new Map()
  for (const ev of events) {
    if (ev.type === 'like' || ev.type === 'favorite') {
      likedAt.set(ev.imageId, Math.max(likedAt.get(ev.imageId) || 0, ev.createdAt || 0))
    }
  }
  for (const img of images) {
    if (img.isFavorite && !likedAt.has(img.id)) {
      likedAt.set(img.id, img.lastViewedAt || img.importedAt || 0)
    }
  }
  const recent = [...likedAt.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit)
  const counts = new Map()
  for (const [id] of recent) {
    for (const t of tagsByImage.get(id) || []) counts.set(t, (counts.get(t) || 0) + 1)
  }
  return counts
}

export function scoreImage(img, ctx, cfg, now) {
  const tags = ctx.tagsByImage.get(img.id) || []
  const norm = tags.length ? Math.sqrt(tags.length) : 1

  let affinity = 0
  for (const t of tags) affinity += ctx.profile.get(t) || 0
  affinity = affinity / norm

  let content = 0
  for (const t of tags) content += ctx.likedTags.get(t) || 0
  content = content / norm

  const ageDays = Math.max(0, (now - (img.importedAt || now)) / 86400000)
  const freshness = Math.max(0, 1 - ageDays / 30)

  let recent = 0
  if (img.lastViewedAt) {
    const hours = Math.max(0, (now - img.lastViewedAt) / 3600000)
    const freq = Math.min(1, (img.viewCount || 0) / Math.max(1, cfg.cooldownWindow))
    recent = Math.max(0, 1 - hours / 24) * freq
  }

  return (
    cfg.wAffinity * affinity +
    cfg.wContent * content +
    cfg.wFreshness * freshness -
    cfg.wRecent * recent
  )
}

function violatesConsecutive(tags, recentGroups, n) {
  if (!tags.length || recentGroups.length < n) return false
  const last = recentGroups.slice(-n)
  return tags.some((t) => last.every((group) => group.includes(t)))
}

/**
 * Top-K + Softmax 加权随机抽样，并施加连续同标签约束；ε-greedy 保留全局探索。
 * 性能优化：预先排序一次 + 活跃位图 + 头部游标，利用分支每步只取前 topK 个存活候选，
 * 避免旧实现每步对剩余候选全量排序与 splice 的 O(N² log N)。
 */
export function rank(scored, tagsByImage, cfg) {
  const total = scored.length
  if (!total) return []

  const sorted = scored.slice().sort((a, b) => b.score - a.score)
  const pos = new Map()
  for (let i = 0; i < sorted.length; i++) pos.set(sorted[i], i)

  const alive = new Uint8Array(total).fill(1)
  let aliveCount = total
  let head = 0
  const recentGroups = []
  const maxRecent = cfg.maxConsecutiveTag + 4
  const topK = Math.max(1, Math.min(Math.floor(cfg.topK) || 1, total))
  const result = []

  const collectTop = (k) => {
    while (head < total && !alive[head]) head++
    const pool = []
    for (let i = head; i < total && pool.length < k; i++) {
      if (alive[i]) pool.push(sorted[i])
    }
    return pool
  }

  const collectAlive = () => {
    while (head < total && !alive[head]) head++
    const pool = []
    for (let i = head; i < total; i++) {
      if (alive[i]) pool.push(sorted[i])
    }
    return pool
  }

  const removeItem = (item) => {
    const idx = pos.get(item)
    if (idx === undefined || !alive[idx]) return
    alive[idx] = 0
    aliveCount--
    while (head < total && !alive[head]) head++
  }

  while (aliveCount > 0) {
    const pool = Math.random() < cfg.epsilon ? collectAlive() : collectTop(topK)
    let candidates = pool.filter(
      (it) => !violatesConsecutive(tagsByImage.get(it.id) || [], recentGroups, cfg.maxConsecutiveTag),
    )
    if (!candidates.length) candidates = pool
    const picked = softmaxPick(candidates, cfg.temperature)

    result.push(picked.id)
    recentGroups.push(tagsByImage.get(picked.id) || [])
    if (recentGroups.length > maxRecent) recentGroups.shift()
    removeItem(picked)
  }
  return result
}

export async function buildFeed(mode, options = {}) {
  const now = Date.now()
  const all = await db.allImages()
  const only = options.onlyIds ? new Set(options.onlyIds) : null
  const exclude = options.excludeIds ? new Set(options.excludeIds) : null
  const usable = all.filter(
    (i) => !i.isDeleted && (!only || only.has(i.id)) && !(exclude && exclude.has(i.id)),
  )
  const ids = usable.map((i) => i.id)
  if (mode !== 'personal' || ids.length < 2) return shuffle(ids)

  const cfg = clampSettings({ ...(await loadSettings()), ...(options.settings || {}) })
  const [events, tagRows] = await Promise.all([db.allEvents(), (await getDB()).getAll('imageTags')])
  const tagsByImage = new Map()
  for (const row of tagRows) {
    if (!tagsByImage.has(row.imageId)) tagsByImage.set(row.imageId, [])
    tagsByImage.get(row.imageId).push(row.tagId)
  }

  const profile = buildProfile(events, usable, tagsByImage, now, cfg.halfLifeDays)
  const likedTags = buildLikedTags(events, usable, tagsByImage)
  const scored = usable.map((img) => ({
    id: img.id,
    score: scoreImage(img, { profile, likedTags, tagsByImage }, cfg, now),
  }))
  return rank(scored, tagsByImage, cfg)
}
