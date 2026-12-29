import { eventRepo } from '../repositories/eventRepo'
import { settingRepo } from '../repositories/settingRepo'
import { tagRepo } from '../repositories/tagRepo'
import { subscribeDomainEvent } from './events/domainEvents'
import { listAllMedia } from './media/catalog'
import { BOUNDS, DEFAULTS } from './recommendation/paramRegistry'

// 参数元数据注册表统一生成 DEFAULTS / BOUNDS；同时向设置页与测试重导出
export { DEFAULTS, BOUNDS } from './recommendation/paramRegistry'
export {
  PARAM_DEFS,
  PARAM_BY_KEY,
  PARAM_UI_GROUPS,
  formatParamValue,
} from './recommendation/paramRegistry'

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

// 参数读取做短缓存，设置页保存后立即失效；避免每次重排都全表扫描 settings
let settingsCache = null
let settingsCacheAt = 0
const SETTINGS_CACHE_TTL = 2000

export function invalidateSettingsCache() {
  settingsCache = null
  settingsCacheAt = 0
}

// 设置缓存订阅领域事件：本标签页或跨标签页修改推荐参数后自动失效
subscribeDomainEvent('settings:changed', () => {
  invalidateSettingsCache()
})

async function loadSettings(force = false) {
  const now = Date.now()
  if (!force && settingsCache && now - settingsCacheAt < SETTINGS_CACHE_TTL) {
    return { ...settingsCache }
  }
  const raw = {}
  const rows = await settingRepo.getAllSettings()
  for (const row of rows) {
    const key = String(row.key).startsWith('rec.') ? row.key.slice(4) : null
    if (key && key in DEFAULTS && typeof row.value === 'number' && Number.isFinite(row.value)) {
      raw[key] = row.value
    }
  }
  settingsCache = clampSettings(raw)
  settingsCacheAt = Date.now()
  return { ...settingsCache }
}

export async function getRecSettings() {
  return loadSettings(true)
}

export async function saveRecSetting(key, value) {
  if (!(key in DEFAULTS)) throw new Error('未知推荐参数')
  const safe = clampSettings({ [key]: value })[key]
  await settingRepo.setSetting(`rec.${key}`, safe)
  invalidateSettingsCache()
  return safe
}

export async function resetRecSettings() {
  for (const key of Object.keys(DEFAULTS)) {
    await settingRepo.deleteSetting(`rec.${key}`)
  }
  invalidateSettingsCache()
  return { ...DEFAULTS }
}

// ---------- 色彩 / 配文相似（内容相似扩展，同时兼顾弱标签图片） ----------

export function parseHexColor(hex) {
  if (typeof hex !== 'string') return null
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export function colorSimilarity(hexA, hexB) {
  const a = parseHexColor(hexA)
  const b = parseHexColor(hexB)
  if (!a || !b) return 0
  const d = Math.sqrt(
    ((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2) / (3 * 255 * 255),
  )
  return Math.max(0, 1 - d)
}

/** 将主色映射为明暗档（0 暗 / 1 中 / 2 亮），用于视觉节奏混排 */
export function colorTone(hex) {
  const c = parseHexColor(hex)
  if (!c) return null
  const lum = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]
  if (lum < 72) return 0
  if (lum > 184) return 2
  return 1
}

export function captionTokens(text) {
  const out = new Set()
  const lower = String(text || '').toLowerCase()
  const segs = lower.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  for (const seg of segs) {
    if (/^[\u4e00-\u9fff]+$/.test(seg)) {
      if (seg.length === 1) out.add(seg)
      for (let i = 0; i < seg.length - 1; i++) out.add(seg.slice(i, i + 2))
    } else if (seg.length >= 2) {
      out.add(seg)
    }
  }
  return out
}

function captionSimilarity(caption, likedTokens) {
  if (!caption || !likedTokens?.size) return 0
  const tokens = captionTokens(caption)
  if (!tokens.size) return 0
  let hit = 0
  for (const t of tokens) if (likedTokens.has(t)) hit++
  return hit / tokens.size
}

function bestColorSimilarity(hex, likedColors) {
  if (!likedColors?.length) return 0
  let best = 0
  for (const c of likedColors) best = Math.max(best, colorSimilarity(hex, c))
  return best
}

// ---------- 推荐特征注册表（特征注册化）：统一驱动打分、解释与扩展 ----------
// 每个特征声明 { key, label, weightKey, sign, compute, explain }；
// scoreImage 按注册表加权求和，新增特征只需登记一次。
export const SCORE_FEATURES = [
  {
    key: 'affinity',
    label: '标签亲和度',
    weightKey: 'wAffinity',
    sign: 1,
    compute: ({ ctx, tags, norm }) => {
      let affinity = 0
      for (const t of tags) affinity += ctx.profile.get(t) || 0
      return affinity / norm
    },
    explain: (value) => (value > 0.15 ? '常看标签匹配' : ''),
  },
  {
    key: 'content',
    label: '近期喜欢标签相似',
    weightKey: 'wContent',
    sign: 1,
    compute: ({ ctx, tags, norm }) => {
      let content = 0
      for (const t of tags) content += ctx.likedTags.get(t) || 0
      return content / norm
    },
    explain: (value) => (value > 0 ? '与近期喜欢标签相似' : ''),
  },
  {
    key: 'color',
    label: '主色相似',
    weightKey: 'wColor',
    sign: 1,
    compute: ({ img, ctx }) =>
      ctx.likedColors?.length ? bestColorSimilarity(img.dominantColor, ctx.likedColors) : 0,
    explain: (value) => (value >= 0.85 ? '色调接近近期喜欢的图片' : ''),
  },
  {
    key: 'caption',
    label: '配文相似',
    weightKey: 'wCaption',
    sign: 1,
    compute: ({ img, ctx }) =>
      ctx.likedTokens?.size ? captionSimilarity(img.caption, ctx.likedTokens) : 0,
    explain: (value) => (value >= 0.4 ? '配文与近期喜欢的图片相似' : ''),
  },
  {
    key: 'freshness',
    label: '新导入加权',
    weightKey: 'wFreshness',
    sign: 1,
    compute: ({ img, now }) => {
      const ageDays = Math.max(0, (now - (img.importedAt || now)) / 86400000)
      return Math.max(0, 1 - ageDays / 30)
    },
    explain: (value) => (value >= 0.7 ? '新导入内容，优先展示' : ''),
  },
  {
    key: 'recent',
    label: '近期浏览降权',
    weightKey: 'wRecent',
    sign: -1,
    compute: ({ img, cfg, now }) => {
      if (!img.lastViewedAt) return 0
      const hours = Math.max(0, (now - img.lastViewedAt) / 3600000)
      const base = cfg.recentBase ?? DEFAULTS.recentBase
      const freq = Math.min(1, Math.max(base, (img.viewCount || 0) / Math.max(1, cfg.cooldownWindow)))
      return Math.max(0, 1 - hours / 24) * freq
    },
    explain: () => '',
  },
  {
    key: 'videoEngagement',
    label: '视频完播偏好',
    weightKey: 'wVideoEngagement',
    sign: 1,
    compute: ({ img, ctx }) =>
      img.mediaType === 'video' && ctx.videoEngagement != null ? ctx.videoEngagement - 0.5 : 0,
    explain: (value) => (value > 0 ? '近期视频完播表现好' : ''),
  },
]

function clamp01(value) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0
}

// 由事件 + 收藏构建标签偏好画像：停留越久越正、skip 为负、like/favorite 强正，随时间衰减。
// 视频事件（mediaType='video'）额外按播放进度/完播加成，开头快速划走额外降权；图片事件口径保持不变。
export function buildProfile(events, images, tagsByImage, now, halfLifeDays, videoCfg = {}) {
  const affinity = new Map()
  const add = (tagId, v) => affinity.set(tagId, (affinity.get(tagId) || 0) + v)
  const halfLifeMs = Math.max(1, halfLifeDays) * 86400000
  const wVideoComplete = Number.isFinite(videoCfg.wVideoComplete)
    ? videoCfg.wVideoComplete
    : DEFAULTS.wVideoComplete
  const wVideoQuickSkip = Number.isFinite(videoCfg.wVideoQuickSkip)
    ? videoCfg.wVideoQuickSkip
    : DEFAULTS.wVideoQuickSkip

  for (const ev of events) {
    const isVideo = ev.mediaType === 'video'
    let w
    if (ev.type === 'view') {
      const dwell = ev.dwellMs || 0
      w = dwell >= 5000 ? 1.5 : dwell >= 2000 ? 1 : 0.4
      if (ev.zoomed) w *= 1.25 // 放大细看视为更强正向信号
      if (isVideo) {
        const progress = clamp01(ev.progress ?? (ev.completed ? 1 : 0))
        const complete = !!ev.completed || progress >= 0.9
        w *= 1 + wVideoComplete * (complete ? 1 : progress * 0.5)
      }
    } else if (ev.type === 'skip') {
      w = -0.6
      if (isVideo && !ev.completed && clamp01(ev.progress ?? 0) < 0.1) {
        w -= wVideoQuickSkip
      }
    } else if (ev.type === 'like' || ev.type === 'favorite') {
      w = 2
    } else if (ev.type === 'revisit') {
      w = 0.8 // 回看上一张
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

/**
 * 近期视频播放完成度（0~1，按半衰期衰减）：完播计 1，部分播放按进度计；无视频事件返回 null。
 * 用于视频偏好项：完播表现好时提高视频候选分，频繁快划时降低。
 */
export function computeVideoEngagement(events, now = Date.now(), halfLifeDays = 7) {
  const halfLifeMs = Math.max(1, halfLifeDays) * 86400000
  let weighted = 0
  let weightSum = 0
  for (const ev of events || []) {
    if (ev.mediaType !== 'video') continue
    if (ev.type !== 'view' && ev.type !== 'skip') continue
    const progress = clamp01(
      ev.progress ?? (ev.completed ? 1 : ev.type === 'view' ? 0.5 : 0),
    )
    const value = ev.completed || progress >= 0.9 ? 1 : progress
    const age = Math.max(0, now - (ev.createdAt || now))
    const decay = Math.pow(0.5, age / halfLifeMs)
    weighted += value * decay
    weightSum += decay
  }
  return weightSum > 0 ? weighted / weightSum : null
}

function getRecentLikedIds(events, images, limit = 12) {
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
  return [...likedAt.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id]) => id)
}

// 近期喜欢的图片标签分布，用于内容相似；优先使用收藏事件时间，无事件的历史收藏回退到最后浏览/导入时间
export function buildLikedTags(events, images, tagsByImage, limit = 12) {
  const counts = new Map()
  for (const id of getRecentLikedIds(events, images, limit)) {
    for (const t of tagsByImage.get(id) || []) counts.set(t, (counts.get(t) || 0) + 1)
  }
  return counts
}

/** 近期喜欢图片的主色与已确认配文词集合（候选配文不参与，避免污染推荐） */
export function buildLikedContent(events, images, limit = 12) {
  const ids = getRecentLikedIds(events, images, limit)
  const byId = new Map(images.map((i) => [i.id, i]))
  const likedColors = []
  const likedTokens = new Set()
  for (const id of ids) {
    const img = byId.get(id)
    if (!img) continue
    if (parseHexColor(img.dominantColor)) likedColors.push(img.dominantColor)
    if (img.caption) {
      for (const token of captionTokens(img.caption)) likedTokens.add(token)
    }
  }
  return { likedColors, likedTokens }
}

export function scoreImage(img, ctx, cfg, now) {
  const tags = ctx.tagsByImage.get(img.id) || []
  const norm = tags.length ? Math.sqrt(tags.length) : 1
  const featureCtx = { img, ctx, cfg, now, tags, norm }
  let score = 0
  for (const feature of SCORE_FEATURES) {
    const weight = cfg[feature.weightKey] ?? DEFAULTS[feature.weightKey] ?? 0
    if (!weight) continue
    score += (feature.sign || 1) * weight * feature.compute(featureCtx)
  }
  return score
}

/** 特征贡献解释（供调试/“为什么刷到它”扩展；不改变既有 buildReason 文案） */
export function explainScore(img, ctx, cfg, now) {
  const tags = ctx.tagsByImage.get(img.id) || []
  const norm = tags.length ? Math.sqrt(tags.length) : 1
  const featureCtx = { img, ctx, cfg, now, tags, norm }
  const out = []
  for (const feature of SCORE_FEATURES) {
    const weight = cfg[feature.weightKey] ?? DEFAULTS[feature.weightKey] ?? 0
    if (!weight) continue
    const value = feature.compute(featureCtx)
    out.push({
      key: feature.key,
      label: feature.label,
      value,
      contribution: (feature.sign || 1) * weight * value,
      text: feature.explain?.(value) || '',
    })
  }
  return out
}

function violatesConsecutive(tags, recentGroups, n) {
  const len = recentGroups.length
  if (!tags.length || len < n) return false
  const start = len - n
  for (let ti = 0; ti < tags.length; ti++) {
    const tag = tags[ti]
    let inAll = true
    for (let gi = start; gi < len; gi++) {
      if (!recentGroups[gi].includes(tag)) {
        inAll = false
        break
      }
    }
    if (inAll) return true
  }
  return false
}

function violatesTone(tone, recentTones, n) {
  if (tone == null || n < 2 || recentTones.length < n) return false
  const start = recentTones.length - n
  for (let i = start; i < recentTones.length; i++) {
    if (recentTones[i] !== tone) return false
  }
  return true
}

// 多样性约束链（约束链注册化）：按顺序评估；hard=直接排除，soft=有替代候选时优先排除（无候选时回退）
export const DIVERSITY_CONSTRAINTS = [
  {
    key: 'tag',
    label: '连续同标签上限',
    level: 'hard',
    check: (tags, _tone, _isVideo, _videoRun, recentGroups, _recentTones, cfg) =>
      violatesConsecutive(tags, recentGroups, cfg.maxConsecutiveTag),
  },
  {
    key: 'tone',
    label: '连续同明暗上限',
    level: 'soft',
    check: (_tags, tone, _isVideo, _videoRun, _recentGroups, recentTones, cfg) =>
      violatesTone(tone, recentTones, cfg.maxConsecutiveTone ?? DEFAULTS.maxConsecutiveTone),
  },
  {
    key: 'video',
    label: '连续视频上限',
    level: 'soft',
    check: (_tags, _tone, isVideo, videoRun, _recentGroups, _recentTones, cfg) =>
      isVideo &&
      videoRun >= Math.max(1, Math.floor(cfg.maxConsecutiveVideo ?? DEFAULTS.maxConsecutiveVideo)),
  },
]

/** 返回违规级别：0 无 / 1 仅软约束（明暗或视频节奏）/ 2 硬约束（同标签），供 rank 分组候选 */
export function diversityViolationCode(tags, tone, isVideo, videoRun, recentGroups, recentTones, cfg) {
  let code = 0
  for (let i = 0; i < DIVERSITY_CONSTRAINTS.length; i++) {
    const constraint = DIVERSITY_CONSTRAINTS[i]
    if (!constraint.check(tags, tone, isVideo, videoRun, recentGroups, recentTones, cfg)) continue
    if (constraint.level === 'hard') return 2
    code = 1
  }
  return code
}

/**
 * Top-K + Softmax 加权随机抽样，并施加多样性约束链（同标签/明暗/视频节奏）；ε-greedy 保留全局探索。
 * 性能：预排序一次 + 活跃位图 + 头部游标；利用分支只取前 topK，探索分支单次遍历存活项并分组候选，
 * 避免每步全量排序、slice 分配与多次过滤。
 */
export function rank(scored, tagsByImage, cfg, colorsByImage = null) {
  const total = scored.length
  if (!total) return []

  const sorted = scored.slice().sort((a, b) => b.score - a.score)
  const pos = new Map()
  for (let i = 0; i < sorted.length; i++) pos.set(sorted[i], i)

  const alive = new Uint8Array(total).fill(1)
  let aliveCount = total
  let head = 0
  const recentGroups = []
  const recentTones = []
  const maxRecent = cfg.maxConsecutiveTag + 4
  const toneLimit = cfg.maxConsecutiveTone ?? DEFAULTS.maxConsecutiveTone
  const toneWindow = Math.max(maxRecent, toneLimit + 4)
  const topK = Math.max(1, Math.min(Math.floor(cfg.topK) || 1, total))
  const result = []

  const toneByPos = colorsByImage
    ? sorted.map((it) => colorTone(colorsByImage.get(it.id)))
    : null
  const tagsByPos = sorted.map((it) => tagsByImage.get(it.id) || [])
  // 视频节奏约束（属于多样性约束链的 soft 约束）
  const videoByPos = sorted.map((it) => it.mediaType === 'video')
  let videoRun = 0

  const collectTop = (k) => {
    while (head < total && !alive[head]) head++
    const pool = []
    for (let i = head; i < total && pool.length < k; i++) {
      if (alive[i]) pool.push(i)
    }
    return pool
  }

  const pickFromIndices = (indices) => {
    const candidates = indices.map((idx) => sorted[idx])
    return softmaxPick(candidates, cfg.temperature)
  }

  while (aliveCount > 0) {
    let picked
    if (Math.random() < cfg.epsilon) {
      // 全局探索：单次遍历存活候选，按约束分组，避免额外数组分配与多次 filter
      while (head < total && !alive[head]) head++
      const both = []
      const tagOnly = []
      for (let i = head; i < total; i++) {
        if (!alive[i]) continue
        const code = diversityViolationCode(
          tagsByPos[i],
          toneByPos ? toneByPos[i] : null,
          videoByPos[i],
          videoRun,
          recentGroups,
          recentTones,
          cfg,
        )
        if (code === 2) continue
        if (code === 1) {
          tagOnly.push(i)
        } else {
          both.push(i)
        }
      }
      if (both.length) picked = pickFromIndices(both)
      else if (tagOnly.length) picked = pickFromIndices(tagOnly)
      else {
        const all = []
        for (let i = head; i < total; i++) if (alive[i]) all.push(i)
        picked = pickFromIndices(all)
      }
    } else {
      const pool = collectTop(topK)
      let candidates = []
      let tagFallback = []
      for (const idx of pool) {
        const code = diversityViolationCode(
          tagsByPos[idx],
          toneByPos ? toneByPos[idx] : null,
          videoByPos[idx],
          videoRun,
          recentGroups,
          recentTones,
          cfg,
        )
        if (code === 2) continue
        tagFallback.push(idx)
        if (code === 0) {
          candidates.push(idx)
        }
      }
      if (!candidates.length) candidates = tagFallback.length ? tagFallback : pool
      picked = pickFromIndices(candidates)
    }

    const idx = pos.get(picked)
    result.push(picked.id)
    recentGroups.push(tagsByPos[idx])
    if (recentGroups.length > maxRecent) recentGroups.shift()
    if (toneByPos) {
      recentTones.push(toneByPos[idx])
      if (recentTones.length > toneWindow) recentTones.shift()
    }
    if (videoByPos[idx]) videoRun++
    else videoRun = 0
    if (idx !== undefined && alive[idx]) {
      alive[idx] = 0
      aliveCount--
      while (head < total && !alive[head]) head++
    }
  }
  return result
}

// 轻量“为什么刷到它”解释：随 buildFeed 缓存，供详情/浮层展示
const reasonCache = new Map()

export function getFeedReason(id) {
  return reasonCache.get(id) || ''
}

function buildReason(img, ctx, cfg, now, colorSim, captionSim, tags) {
  const namesOf = (ids) =>
    ids
      .map((id) => ctx.tagNameById.get(id) || '')
      .filter(Boolean)
      .slice(0, 3)
  const likedOverlap = tags.filter((t) => (ctx.likedTags.get(t) || 0) > 0)
  if (likedOverlap.length) {
    const names = namesOf(
      likedOverlap.sort((a, b) => (ctx.likedTags.get(b) || 0) - (ctx.likedTags.get(a) || 0)),
    )
    if (names.length) return `与你近期喜欢的标签相似：${names.join('、')}`
  }
  if (colorSim >= 0.85) return '色调接近近期喜欢的图片'
  if (captionSim >= 0.4) return '配文与近期喜欢的图片相似'
  const positiveTags = tags
    .filter((t) => (ctx.profile.get(t) || 0) > 0.1)
    .sort((a, b) => (ctx.profile.get(b) || 0) - (ctx.profile.get(a) || 0))
  if (positiveTags.length) {
    const names = namesOf(positiveTags)
    if (names.length) return `常看标签：${names.join('、')}`
  }
  const ageDays = Math.max(0, (now - (img.importedAt || now)) / 86400000)
  if (img.mediaType === 'video' && ctx.videoEngagement != null && ctx.videoEngagement >= 0.65) {
    return '近期视频完播表现好，优先展示'
  }
  if (ageDays <= 9) return '新导入图片，优先展示'
  return '探索新内容，保持刷图新鲜感'
}

export async function buildFeed(mode, options = {}) {
  const now = Date.now()
  // 混合媒体目录：图片（数字 id）+ 视频（`v:<id>` 键），共享事件与标签画像
  const all = await listAllMedia()
  const only = options.onlyIds ? new Set(options.onlyIds) : null
  const exclude = options.excludeIds ? new Set(options.excludeIds) : null
  const usable = all.filter(
    (i) => !i.isDeleted && (!only || only.has(i.id)) && !(exclude && exclude.has(i.id)),
  )
  const ids = usable.map((i) => i.id)
  if (mode !== 'personal' || ids.length < 2) return shuffle(ids)

  const cfg = clampSettings({ ...(await loadSettings()), ...(options.settings || {}) })
  const [allEvents, tagRows, tags] = await Promise.all([
    eventRepo.allEvents(),
    tagRepo.allImageTags(),
    tagRepo.allTags(),
  ])
  const usableIds = new Set(ids)
  // 回收站媒体（图片/视频）不参与画像与近期喜欢（恢复后事件仍在，会自动重新计入）
  const events = allEvents.filter((ev) => usableIds.has(ev.imageId))

  const tagsByImage = new Map()
  for (const row of tagRows) {
    if (!tagsByImage.has(row.imageId)) tagsByImage.set(row.imageId, [])
    tagsByImage.get(row.imageId).push(row.tagId)
  }
  const tagNameById = new Map((tags || []).map((t) => [t.id, t.name]))
  const profile = buildProfile(events, usable, tagsByImage, now, cfg.halfLifeDays, cfg)
  const likedTags = buildLikedTags(events, usable, tagsByImage)
  const { likedColors, likedTokens } = buildLikedContent(events, usable)
  const videoEngagement = computeVideoEngagement(events, now, cfg.halfLifeDays)
  const ctx = { profile, likedTags, tagsByImage, likedColors, likedTokens, tagNameById, videoEngagement }

  const colorsByImage = new Map()
  for (const img of usable) {
    if (img.dominantColor) colorsByImage.set(img.id, img.dominantColor)
  }

  const scored = usable.map((img) => {
    const tagsOfImage = tagsByImage.get(img.id) || []
    const colorSim = likedColors.length ? bestColorSimilarity(img.dominantColor, likedColors) : 0
    const captionSim = likedTokens.size ? captionSimilarity(img.caption, likedTokens) : 0
    reasonCache.set(img.id, buildReason(img, ctx, cfg, now, colorSim, captionSim, tagsOfImage))
    return { id: img.id, score: scoreImage(img, ctx, cfg, now), mediaType: img.mediaType }
  })
  return rank(scored, tagsByImage, cfg, colorsByImage)
}
