/**
 * 服务端抓取图站元数据，生成静态 gallery.json 供前端展示。
 * 在 GitHub Actions（或本地 node scripts/fetch-gallery.mjs）中运行。
 *
 * 说明：
 * - 图站 JSON 接口无 CORS 头，浏览器无法直连，故在服务端/构建时抓取。
 * - 图片不下载，前端用 display_url 直链显示（已在浏览器验证可加载）。
 * - 遵守图站服务条款，仅个人使用；低频抓取，不做高频爬取。
 *
 * 接口实测（2026-12-16）：
 * - /get_next_image_urls/?limit=N 服务端固定返回 10 条，参数无效。
 * - /get_previous_image_urls/?id=X 每次返回 id 之前的一组（实测约 1 条），
 *   可用返回的 id 继续向前链式翻页，逐条累积到目标数量。
 * - 请求间加延迟，控制总量（默认目标 150 条、上限 240 次请求）。
 */
import { appendFileSync, readFileSync } from 'node:fs'
import { writeFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatGalleryFreshnessNotice } from '../src/services/galleryFreshness.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const OUT = resolve(ROOT, 'public/gallery.json')
const CHECK_ONLY = process.argv.includes('--check-only')

const ORIGIN = 'https://www.picllery.com'
const UA = 'Mozilla/5.0 (compatible; FluxGallery/1.0; personal use)'
const TARGET = Number(process.env.GALLERY_TARGET || 150)
const MAX_REQUESTS = Number(process.env.GALLERY_MAX_REQUESTS || 240)
const DELAY_MS = Number(process.env.GALLERY_DELAY_MS || 200)
const START_ID = Number(process.env.GALLERY_START_ID || 1407)
const RETRIES = Number(process.env.GALLERY_FETCH_RETRIES || 3)
const RETRY_DELAY_MS = Number(process.env.GALLERY_RETRY_DELAY_MS || 800)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function fetchJson(path) {
  let lastErr
  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    try {
      const res = await fetch(ORIGIN + path, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
      })
      if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`)
      return await res.json()
    } catch (e) {
      lastErr = e
      if (attempt < RETRIES) {
        console.warn(`  ↻ ${path} 第 ${attempt} 次失败：${e.message}，${RETRY_DELAY_MS * attempt}ms 后重试`)
        await sleep(RETRY_DELAY_MS * attempt)
      }
    }
  }
  throw lastErr
}

function normalize(p) {
  const url = p.display_url || p.image_url || p.medium_url
  return {
    id: p.id,
    imageUrl: url ? (url.startsWith('http') ? url : ORIGIN + url) : '',
    caption: p.caption || '',
    tags: Array.isArray(p.tags) ? p.tags : [],
    author: p.author_display_name || p.author_username || '',
    width: p.image_width || 0,
    height: p.image_height || 0,
    likes: p.like_count || 0,
    sourceUrl: `${ORIGIN}/photo/${p.id}/`,
  }
}

async function main() {
  const seen = new Map()
  let requests = 0

  async function collect(path) {
    const data = await fetchJson(path)
    const list = data.photos || []
    for (const p of list) {
      const item = normalize(p)
      if (item.imageUrl && !seen.has(item.id)) seen.set(item.id, item)
    }
    return list
  }

  // 1) 先取「最新」一批（约 10 条）
  try {
    await collect('/get_next_image_urls/?limit=20')
    requests++
    console.log(`✓ next: 累计 ${seen.size} 条`)
  } catch (e) {
    console.warn(`✗ next: ${e.message}`)
  }

  // 2) 用 previous 接口反复翻页，逐条累积到目标数量。
  //    实测该接口每次返回 id 之前的一张（近似随机），故收集全部返回项并按 id 去重；
  //    每轮把游标换成刚发现的新 id 以探索不同区间，连续多轮无新增则换基准退避。
  let cursor = START_ID
  let stale = 0
  while (seen.size < TARGET && requests < MAX_REQUESTS) {
    try {
      const before = seen.size
      const list = await collect(`/get_previous_image_urls/?id=${cursor}&limit=20`)
      requests++
      const added = seen.size - before
      const fresh = list.find((p) => p.id !== cursor)
      if (fresh) cursor = fresh.id
      if (added > 0) stale = 0
      else stale++
      if (stale >= 8) {
        cursor = Math.max(1, cursor - 137) // 换一个更早的基准区间重试
        stale = 0
      }
      console.log(`  previous #${requests}: 累计 ${seen.size} 条，cursor=${cursor}`)
    } catch (e) {
      console.warn(`✗ previous id=${cursor}: ${e.message}`)
      stale++
      if (stale >= 8) break
    }
    await sleep(DELAY_MS)
  }

  const photos = Array.from(seen.values())
  if (!photos.length) {
    console.error('✗ 未抓取到任何图片，保留现有 public/gallery.json 不覆盖')
    process.exitCode = 1
    return
  }
  const payload = {
    fetchedAt: new Date().toISOString(),
    source: ORIGIN,
    note: `图片为外站直链，仅个人使用；显示依赖来源站可用性。共 ${photos.length} 条。`,
    photos,
  }

  await mkdir(dirname(OUT), { recursive: true })
  await writeFile(OUT, JSON.stringify(payload, null, 2), 'utf-8')
  console.log(`✓ 写入 ${OUT}，共 ${photos.length} 条（请求 ${requests} 次）`)
}

function warn(message) {
  if (process.env.GITHUB_ACTIONS === 'true') console.log(`::warning::${message}`)
  else console.warn(`⚠ ${message}`)
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ⚠️ ${message}\n\n`)
  }
}

/** 仅检查现有 gallery.json 的新鲜度，不发起网络请求；供 CI 在抓取后标记陈旧数据 */
function checkFreshness() {
  let payload
  try {
    payload = JSON.parse(readFileSync(OUT, 'utf-8'))
  } catch (e) {
    warn(`无法读取现有 public/gallery.json 以核对元数据日期：${e.message}`)
    return
  }
  const notice = formatGalleryFreshnessNotice(payload?.fetchedAt)
  if (notice) warn(notice)
  else console.log('✓ 发现图库元数据在新鲜度阈值内')
}

if (CHECK_ONLY) {
  checkFreshness()
} else {
  main().catch((e) => {
    console.error('抓取失败:', e)
    process.exitCode = 1
  })
}
