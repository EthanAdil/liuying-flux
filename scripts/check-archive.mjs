#!/usr/bin/env node
/**
 * 归档守卫：确保每次代码调整都有对应的本地任务归档（归档不进 Git）。
 *
 * 默认模式（pre-commit）：
 *   - 若暂存区包含代码改动，要求本地存在当日（或跨零点时前一日）的归档文件。
 *   - 每个自然日最多 1 个 YYYY-MM-DD_<当日综合主题>.md 归档文件，发现同日多文件则拒绝提交。
 *   - 豁免：SKIP_ARCHIVE_CHECK=1，或提交信息含 [no-archive]（纯 chore / 回滚等）。
 *
 * 巡检模式（本地手动运行）：
 *   node scripts/check-archive.mjs --audit [days]
 *   - 检查最近 N 个自然日内有代码提交的日子是否都存在当日本地归档，并检查是否存在同日多文件。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const ARCHIVE_DIR = 'docs/tasks/archive'
const TEMPLATE = `${ARCHIVE_DIR}/_TEMPLATE.md`
const CODE_PREFIXES = ['src/', 'scripts/', '.github/workflows/']
const CODE_FILES = ['index.html', 'vite.config.js', 'package.json', 'package-lock.json']
const ARCHIVE_NAME = /^(\d{4}-\d{2}-\d{2})_.+\.md$/
const EXEMPT_RE = /\[no-archive\]/i

function git(args) {
  try {
    return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch {
    return ''
  }
}

function localDate(offsetDays = 0) {
  const d = new Date()
  d.setDate(d.getDate() + offsetDays)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function isCode(path) {
  return CODE_PREFIXES.some((p) => path.startsWith(p)) || CODE_FILES.includes(path)
}

function commitMessage() {
  const msgPath = resolve(ROOT, '.git/COMMIT_EDITMSG')
  if (!existsSync(msgPath)) return ''
  try {
    return readFileSync(msgPath, 'utf8')
  } catch {
    return ''
  }
}

function localArchives() {
  const dir = resolve(ROOT, ARCHIVE_DIR)
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((name) => ARCHIVE_NAME.test(name))
}

function hasArchiveFor(date, archives) {
  return archives.some((name) => name.startsWith(`${date}_`))
}

function duplicateDates(archives) {
  const byDate = new Map()
  for (const name of archives) {
    const date = name.match(ARCHIVE_NAME)?.[1]
    if (!date) continue
    byDate.set(date, [...(byDate.get(date) || []), name])
  }
  return [...byDate.entries()].filter(([, files]) => files.length > 1)
}

function stagedFiles() {
  return git(['diff', '--cached', '--name-only', '--diff-filter=ACMR'])
    .split('\n')
    .map((f) => f.trim())
    .filter(Boolean)
}

function fail(message) {
  console.error(`\n[归档守卫] ${message}\n`)
  console.error('请按模板创建本地归档（无需 git add）：')
  console.error(`  1. cp "${TEMPLATE}" "${ARCHIVE_DIR}/${localDate()}_<当日综合主题>.md" 并填写内容`)
  console.error('  2. 同日再次修改只更新该文件，不新建第二个日期文件；多文件请合并并更新 INDEX.md')
  console.error('纯 chore / 回滚等无需归档的提交：SKIP_ARCHIVE_CHECK=1 git commit -m "... [no-archive]"\n')
  process.exit(1)
}

function reportDuplicates(duplicates, tag) {
  if (!duplicates.length) return
  const detail = duplicates.map(([date, files]) => `  ${date}（${files.length} 个）：${files.join('、')}`).join('\n')
  console.error(`\n[${tag}] 每个自然日最多 1 个归档文件，以下日期存在同日多文件：\n${detail}\n`)
  console.error(`请按原文件名章节合并到当日唯一的 ${ARCHIVE_DIR}/YYYY-MM-DD_<当日综合主题>.md，并同步 INDEX.md 后重试。\n`)
  process.exit(1)
}

function preCommit() {
  const codeFiles = stagedFiles().filter(isCode)
  if (!codeFiles.length) return

  if (process.env.SKIP_ARCHIVE_CHECK === '1' || EXEMPT_RE.test(commitMessage())) {
    console.warn(`[归档守卫] 已豁免本次提交（${codeFiles.length} 个代码文件），请确认无需归档`)
    return
  }

  const archives = localArchives()
  reportDuplicates(duplicateDates(archives), '归档守卫')

  const today = localDate()
  const yesterday = localDate(-1)
  if (hasArchiveFor(today, archives)) return
  if (hasArchiveFor(yesterday, archives)) {
    console.warn(`[归档守卫] 使用昨日 ${yesterday} 的归档（跨零点提交），若属新调整请补当日归档`)
    return
  }

  fail(`检测到 ${codeFiles.length} 个代码文件改动，但本地缺少 ${today} 的任务归档。\n改动文件：${codeFiles.join(', ')}`)
}

function audit(days) {
  const since = localDate(-days)
  const raw = git(['log', `--since=${since}`, '--date=short', '--format=%ad %s'])
  const commits = raw.split('\n').map((l) => l.trim()).filter(Boolean)
  const codeDays = new Set()
  for (const line of commits) {
    const [date, ...subjectParts] = line.split(/\s+/)
    const subject = subjectParts.join(' ')
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && !EXEMPT_RE.test(subject) && !/^(chore|docs|style|revert)(\(.+\))?:/i.test(subject)) {
      codeDays.add(date)
    }
  }
  const archives = localArchives()
  reportDuplicates(duplicateDates(archives), '归档巡检')
  const missing = [...codeDays].filter((d) => !hasArchiveFor(d, archives))
  if (missing.length) {
    console.error(`[归档巡检] 最近 ${days} 天缺少本地归档的日期：${missing.join(', ')}`)
    process.exit(1)
  }
  console.log(`[归档巡检] 最近 ${days} 天 ${codeDays.size} 个代码提交日均已有本地唯一归档 ✓`)
}

const args = process.argv.slice(2)
if (args[0] === '--audit') {
  const days = Number(args[1]) > 0 ? Number(args[1]) : 7
  audit(days)
} else {
  preCommit()
}
