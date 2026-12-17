import MiniSearch from 'minisearch'
import { db } from './db'

/** 中文 bigram 分词：兼顾单字、相邻两字与整词命中 */
function tokenize(input) {
  const text = input.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')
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

let index = null
let indexedIds = new Set()

export async function rebuildIndex() {
  index = new MiniSearch({
    fields: ['caption', 'originalName'],
    storeFields: ['id'],
    tokenize,
    searchOptions: { prefix: true, fuzzy: 0, combineWith: 'OR' },
  })
  indexedIds = new Set()
  // 文件名对所有图片可检索；候选配文仍不入索引，确认后才参与检索
  const images = (await db.allImages()).filter((i) => !i.isDeleted)
  for (const img of images) index.add(img)
  indexedIds = new Set(images.map((i) => i.id))
}

export async function updateIndex(image) {
  if (!index) await rebuildIndex()
  if (!index) return
  const has = indexedIds.has(image.id)
  const should = !image.isDeleted && !!(image.caption || image.originalName)
  if (has && !should) {
    index.discard(image.id)
    indexedIds.delete(image.id)
  } else if (should) {
    if (has) index.discard(image.id)
    index.add(image)
    indexedIds.add(image.id)
  }
}

export async function search(filters) {
  if (!index) await rebuildIndex()
  let candidateIds = null

  const q = filters.query.trim()
  if (q && index) {
    const results = index.search(q)
    candidateIds = results.map((r) => r.id)
  }

  let tagMatched = null
  if (filters.tagIds.length) {
    const sets = await Promise.all(filters.tagIds.map((t) => db.imagesOfTag(t)))
    const combined =
      filters.tagOp === 'and'
        ? sets.reduce((a, b) => a.filter((x) => b.includes(x)), sets[0])
        : Array.from(new Set(sets.flat()))
    tagMatched = new Set(combined)
  }

  const images = await db.allImages()
  const candidateSet = candidateIds ? new Set(candidateIds) : null
  const result = images
    .filter((img) => !img.isDeleted)
    .filter((img) => (candidateSet ? candidateSet.has(img.id) : true))
    .filter((img) => (tagMatched ? tagMatched.has(img.id) : true))
    .filter((img) => (filters.favoriteOnly ? !!img.isFavorite : true))
    .sort((a, b) => b.importedAt - a.importedAt)

  return result.map((i) => i.id)
}
