import MiniSearch from 'minisearch'
import { tagRepo } from '../repositories/tagRepo'
import { searchIndexRepo } from '../repositories/searchIndexRepo'
import { listAllMedia } from './media/catalog'
import { subscribeDomainEvent } from './events/domainEvents'

/** 中文 bigram 分词：兼顾单字、相邻两字与整词命中 */
export function tokenize(input) {
  const text = String(input || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
  const tokens = []
  for (const seg of text.split(/\s+/).filter(Boolean)) {
    if (/^[\u4e00-\u9fff]+$/.test(seg)) {
      if (seg.length === 1) tokens.push(seg)
      for (let i = 0; i < seg.length - 1; i++) tokens.push(seg.slice(i, i + 2))
      tokens.push(seg)
    } else {
      tokens.push(seg)
    }
  }
  return tokens
}

const INDEX_VERSION = 2
const PERSIST_ID = 'minisearch'
const SEARCH_OPTIONS = {
  fields: ['caption', 'originalName', 'tagNames'],
  storeFields: ['id'],
  tokenize,
  searchOptions: { prefix: true, fuzzy: 0, combineWith: 'OR' },
}

function createIndex() {
  return new MiniSearch(SEARCH_OPTIONS)
}

// 内存数据镜像：检索不再每次读取全表
let mirror = new Map() // id -> image
let imageTagIds = new Map() // imageId -> Set<tagId>
let tagNames = new Map() // tagId -> name
let index = null
let indexedIds = new Set()
let indexedDocs = new Map() // id -> 已写入索引的文档（供 remove 精确移除旧词项）
let loaded = false
let loadPromise = null
let persistTimer = 0

function docOf(img) {
  const ids = imageTagIds.get(img.id)
  const tagNamesText = ids
    ? [...ids]
        .map((id) => tagNames.get(id) || '')
        .filter(Boolean)
        .join(' ')
    : ''
  return {
    id: img.id,
    caption: img.caption || '',
    originalName: img.originalName || '',
    tagNames: tagNamesText,
  }
}

function fingerprint() {
  // 指纹覆盖所有进入索引的字段（配文、文件名、删除状态、标签名与图片-标签关联），
  // 避免持久化防抖窗口内数据库已变化、重启后仍复用陈旧索引。
  const docs = []
  for (const img of mirror.values()) {
    if (img.isDeleted) continue
    docs.push(`${img.id}\u0001${img.caption || ''}\u0001${img.originalName || ''}`)
  }
  docs.sort()
  const tags = [...tagNames.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([id, name]) => `${id}:${name}`)
  const relations = []
  for (const [imageId, set] of imageTagIds) {
    if (mirror.get(imageId)?.isDeleted) continue
    relations.push(`${imageId}:${[...set].sort((a, b) => a - b).join(',')}`)
  }
  relations.sort()
  return `${docs.join('|')}\u0002${tags.join(',')}\u0002${relations.join('|')}`
}

async function loadMirror() {
  if (loaded) return
  if (loadPromise) return loadPromise
  loadPromise = (async () => {
    // 统一媒体目录：图片（数字 id）与视频（v:<id> 键）共同进入检索镜像，
    // 文档字段沿用 caption / originalName / tagNames；候选配文不参与索引。
    const [media, tags, rels] = await Promise.all([
      listAllMedia({ includeDeleted: true }),
      tagRepo.allTags(),
      tagRepo.allImageTags(),
    ])
    mirror = new Map(media.map((item) => [item.id, item]))
    tagNames = new Map(tags.map((t) => [t.id, t.name]))
    imageTagIds = new Map()
    for (const rel of rels) {
      if (!imageTagIds.has(rel.imageId)) imageTagIds.set(rel.imageId, new Set())
      imageTagIds.get(rel.imageId).add(rel.tagId)
    }
    loaded = true
  })().finally(() => {
    loadPromise = null
  })
  return loadPromise
}

async function persistIndex() {
  if (!index) return
  try {
    await searchIndexRepo.putIndex({
      id: PERSIST_ID,
      version: INDEX_VERSION,
      fingerprint: fingerprint(),
      json: JSON.stringify(index.toJSON()),
      updatedAt: Date.now(),
    })
  } catch {
    /* 持久化失败不影响本次会话内的检索 */
  }
}

function schedulePersist() {
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = setTimeout(() => {
    persistTimer = 0
    persistIndex().catch(() => undefined)
  }, 300)
}

function removeFromIndex(id) {
  if (!indexedIds.has(id)) return
  const old = indexedDocs.get(id)
  try {
    if (old) index.remove(old)
    else index.discard(id)
  } catch {
    index.discard(id)
  }
  indexedIds.delete(id)
  indexedDocs.delete(id)
}

function addToIndex(doc) {
  index.add(doc)
  indexedIds.add(doc.id)
  indexedDocs.set(doc.id, doc)
}

function reindexIds(ids) {
  if (!index) return
  for (const id of ids) {
    const img = mirror.get(id)
    if (!img) continue
    removeFromIndex(id)
    if (!img.isDeleted) addToIndex(docOf(img))
  }
}

/** 全量重建内存镜像与 MiniSearch 索引，并持久化到 IndexedDB */
export async function rebuildIndex() {
  loaded = false
  await loadMirror()
  index = createIndex()
  indexedIds = new Set()
  indexedDocs = new Map()
  for (const img of mirror.values()) {
    if (img.isDeleted) continue
    addToIndex(docOf(img))
  }
  await persistIndex()
}

async function ensureReady() {
  await loadMirror()
  if (index) return
  try {
    const row = await searchIndexRepo.getIndex(PERSIST_ID)
    if (row && row.version === INDEX_VERSION && row.fingerprint === fingerprint()) {
      index = MiniSearch.loadJSON(row.json, SEARCH_OPTIONS)
      indexedIds = new Set()
      indexedDocs = new Map()
      for (const img of mirror.values()) {
        if (img.isDeleted) continue
        const doc = docOf(img)
        indexedIds.add(img.id)
        indexedDocs.set(img.id, doc)
      }
      return
    }
  } catch {
    /* 持久化索引损坏或不可读时回退重建 */
  }
  await rebuildIndex()
}

/** 启动预热：优先复用持久化索引，指纹不一致再重建 */
export async function prepareIndex() {
  await ensureReady()
}

export async function updateIndex(image) {
  await ensureReady()
  if (!image || image.id == null) return
  const prev = mirror.get(image.id)
  const merged = { ...(prev || {}), ...image }
  mirror.set(image.id, merged)
  removeFromIndex(image.id)
  if (!merged.isDeleted) addToIndex(docOf(merged))
  schedulePersist()
}

/** 更新图片的标签集合并增量刷新全文索引（标签名可被关键词检索） */
export async function updateImageTags(imageId, tagIds) {
  await ensureReady()
  imageTagIds.set(imageId, new Set(tagIds || []))
  reindexIds([imageId])
  schedulePersist()
}

export async function updateImageTagsBatch(changes) {
  await ensureReady()
  const ids = []
  for (const { imageId, tagIds } of changes || []) {
    imageTagIds.set(imageId, new Set(tagIds || []))
    ids.push(imageId)
  }
  reindexIds(ids)
  schedulePersist()
}

/** 收藏、来源等不参与全文索引、但参与筛选的字段，仅更新内存镜像 */
export async function updateImageMeta(id, patch) {
  await ensureReady()
  const prev = mirror.get(id)
  if (!prev) return
  mirror.set(id, { ...prev, ...patch })
}

export async function updateImageMetaMany(patches) {
  await ensureReady()
  for (const [id, patch] of patches || []) {
    const prev = mirror.get(id)
    if (prev) mirror.set(id, { ...prev, ...patch })
  }
}

/** 标签新增/改名：更新标签名并重建受影响图片的索引文档 */
export async function syncTagRename(tagId, name) {
  await ensureReady()
  tagNames.set(tagId, name)
  const affected = []
  for (const [imageId, set] of imageTagIds) {
    if (set.has(tagId)) affected.push(imageId)
  }
  reindexIds(affected)
  schedulePersist()
}

/** 标签删除：移除标签名与全部图片关联，并刷新受影响文档 */
export async function syncTagDeleted(tagId) {
  await ensureReady()
  tagNames.delete(tagId)
  const affected = []
  for (const [imageId, set] of imageTagIds) {
    if (set.delete(tagId)) affected.push(imageId)
  }
  reindexIds(affected)
  schedulePersist()
}

/** 标签合并：把源标签关联迁移到目标标签并刷新受影响文档 */
export async function syncTagMerged(sourceTagId, targetTagId) {
  await ensureReady()
  const affected = []
  for (const [imageId, set] of imageTagIds) {
    if (set.delete(sourceTagId)) {
      set.add(targetTagId)
      affected.push(imageId)
    }
  }
  tagNames.delete(sourceTagId)
  reindexIds(affected)
  schedulePersist()
}

function parseTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return null
}

/**
 * 组合检索（全部走内存镜像，不再每次 db.allImages 全表读取）：
 * - query：配文 / 文件名 / 标签名全文检索
 * - tagIds + tagOp：标签与/或筛选
 * - favoriteOnly、dateFrom/dateTo（按导入时间）、source（sourceUrl 片段）
 * - sort：relevance（有关键词时默认）| newest | oldest | takenAt | name
 */
export async function search(filters = {}) {
  await ensureReady()
  const query = String(filters.query || '').trim()
  let relevance = null
  if (query && index) {
    const results = index.search(query)
    relevance = new Map(results.map((r) => [r.id, r.score || 0]))
  }

  const tagIds = Array.isArray(filters.tagIds) ? filters.tagIds : []
  let tagMatched = null
  if (tagIds.length) {
    const sets = tagIds.map(() => new Set())
    for (const [imageId, set] of imageTagIds) {
      for (let i = 0; i < tagIds.length; i++) {
        if (set.has(tagIds[i])) sets[i].add(imageId)
      }
    }
    if (filters.tagOp === 'and') {
      tagMatched = new Set([...sets[0]].filter((id) => sets.every((s) => s.has(id))))
    } else {
      tagMatched = new Set()
      for (const s of sets) for (const id of s) tagMatched.add(id)
    }
  }

  const from = parseTimestamp(filters.dateFrom)
  const to = parseTimestamp(filters.dateTo)
  const source = String(filters.source || '')
    .trim()
    .toLowerCase()
  const sort = filters.sort || (query ? 'relevance' : 'newest')

  const result = []
  for (const img of mirror.values()) {
    if (img.isDeleted) continue
    if (relevance && !relevance.has(img.id)) continue
    if (tagMatched && !tagMatched.has(img.id)) continue
    if (filters.favoriteOnly && !img.isFavorite) continue
    const importedAt = img.importedAt || 0
    if (from != null && importedAt < from) continue
    if (to != null && importedAt > to) continue
    if (source && !(img.sourceUrl || '').toLowerCase().includes(source)) continue
    result.push(img)
  }

  if (sort === 'relevance' && relevance) {
    result.sort(
      (a, b) =>
        (relevance.get(b.id) || 0) - (relevance.get(a.id) || 0) ||
        (b.importedAt || 0) - (a.importedAt || 0),
    )
  } else if (sort === 'oldest') {
    result.sort((a, b) => (a.importedAt || 0) - (b.importedAt || 0))
  } else if (sort === 'takenAt') {
    result.sort(
      (a, b) => (b.takenAt || 0) - (a.takenAt || 0) || (b.importedAt || 0) - (a.importedAt || 0),
    )
  } else if (sort === 'name') {
    result.sort((a, b) =>
      String(a.caption || a.originalName || '').localeCompare(
        String(b.caption || b.originalName || ''),
        'zh-Hans-CN',
      ),
    )
  } else {
    result.sort((a, b) => (b.importedAt || 0) - (a.importedAt || 0))
  }
  return result.map((i) => i.id)
}

// ---------- 检索投影订阅（S8 观察者）：媒体/标签/恢复事件触发防抖重建 ----------
let projectionAttached = false
let projectionTimer = 0
let projectionRunning = false
let projectionPending = false
let projectionUnsubs = []

async function runProjectionRefresh() {
  if (projectionRunning) {
    projectionPending = true
    return
  }
  projectionRunning = true
  try {
    // 投影失败时保留当前可用索引，等待后续事件或手动重建；不影响写入与浏览主流程
    await rebuildIndex()
  } catch {
    /* 降级：下次事件或手动重建可恢复 */
  } finally {
    projectionRunning = false
    if (projectionPending) {
      projectionPending = false
      runProjectionRefresh()
    }
  }
}

/**
 * 挂载检索投影订阅：监听 media:changed / tags:changed / library:reloaded 防抖重建索引。
 * 返回卸载函数（测试或热更新使用）。
 */
export function setupSearchProjection({ debounceMs = 40 } = {}) {
  if (projectionAttached) return () => {}
  projectionAttached = true
  const schedule = () => {
    if (projectionTimer) clearTimeout(projectionTimer)
    projectionTimer = setTimeout(() => {
      projectionTimer = 0
      runProjectionRefresh()
    }, debounceMs)
  }
  projectionUnsubs = [
    subscribeDomainEvent('library:reloaded', schedule),
    subscribeDomainEvent('media:changed', schedule),
    subscribeDomainEvent('tags:changed', schedule),
  ]
  return () => {
    if (projectionTimer) clearTimeout(projectionTimer)
    projectionTimer = 0
    for (const unsub of projectionUnsubs) unsub()
    projectionUnsubs = []
    projectionAttached = false
  }
}

/** 立即执行当前防抖中的投影重建（测试与跨标签页同步确认使用） */
export async function flushSearchProjection() {
  if (projectionTimer) {
    clearTimeout(projectionTimer)
    projectionTimer = 0
    await runProjectionRefresh()
  } else if (projectionRunning) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** 投影重建入口（降级恢复 / 手动重建）：失败返回 false 不抛出 */
export async function rebuildSearchProjection() {
  try {
    await rebuildIndex()
    return true
  } catch {
    return false
  }
}
