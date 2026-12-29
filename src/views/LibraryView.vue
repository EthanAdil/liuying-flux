<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import { useImageUrl } from '@/composables/useImageUrl'
import { useDialogFocus } from '@/composables/useDialogFocus'
import { useInfiniteSentinel, useProgressiveList } from '@/composables/useProgressiveList'
import { useCriticalTask } from '@/composables/useCriticalTask'
import { useSideMenu } from '@/composables/useSideMenu'
import { checkImportDuplicates, collectFromDirectory } from '@/services/importer'
import { mediaForFile, mediaOf } from '@/services/media/registry'
import ImageTile from '@/components/ImageTile.vue'
import AppIcon from '@/components/AppIcon.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import LikeHeart from '@/components/LikeHeart.vue'

const store = useAppStore()
const { show } = useToast()
const router = useRouter()
const { open: menuOpen, openMenu } = useSideMenu()

// 能力检测：移动端 webkitdirectory 不可用（Android Chrome 选目录会退化为单文件甚至崩溃，
// iOS 无效），showDirectoryPicker 在移动端也抛 NotSupportedError。
const UA = navigator.userAgent
const isMobile = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(UA)
const isAndroid = /Android/i.test(UA)
// 导入格式约束统一由媒体注册表提供：相册入口用 accept（Android 13+ 直达照片选择器），
// 文件管理器入口显式限定图片格式，避免选中非图片文件。
const imageMedia = mediaOf({ type: 'image' })
const PHOTO_ACCEPT = imageMedia.accept
const IMAGE_FILE_ACCEPT = imageMedia.fileAccept
const useDirPicker = typeof navigator.showDirectoryPicker === 'function'

const isStandalone =
  ['standalone', 'fullscreen', 'minimal-ui'].some(
    (mode) =>
      typeof window.matchMedia === 'function' &&
      window.matchMedia(`(display-mode: ${mode})`).matches,
  ) || window.navigator.standalone === true

const folderInput = ref(null)
const photoInput = ref(null)
const imageFileInput = ref(null)
const cameraInput = ref(null)
const pickerStuck = ref(false)
let pickerTimer = 0

// 若桌面 PWA 容器无法唤起文件选择，可一键跳到 Chrome 打开当前页面
const chromeOpenUrl = computed(() => {
  if (!isAndroid || typeof window === 'undefined') return ''
  const { protocol, host, pathname, search, hash } = window.location
  if (protocol !== 'https:') return window.location.href
  const fallback = encodeURIComponent(window.location.href)
  return `intent://${host}${pathname}${search}${hash}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${fallback};end`
})

function clearPickerTimer() {
  if (pickerTimer) clearTimeout(pickerTimer)
  pickerTimer = 0
}

// 导入类型入口：视频 Tab 仅保留入口与切换占位，后续迭代在 video 分支接入视频选择/预览/导入逻辑
const importType = ref('image') // image | video
const IMPORT_TABS = [
  { key: 'image', icon: 'imagePlus', label: '图片' },
  { key: 'video', icon: 'play', label: '视频', badge: '待开发' },
]

function setImportType(type) {
  if (importType.value === type) return
  importType.value = type
}

/**
 * 仅允许图片进入上传流程：过滤掉非图片文件并给出提示，
 * 保证从任何入口（选择器 / 拖拽 / 粘贴 / 文件夹）都只导入受支持的图片格式。
 */
function importImages(files) {
  if (importType.value !== 'image') return
  const list = Array.from(files || [])
  if (!list.length) return
  const images = list.filter((file) => mediaForFile(file)?.type === 'image')
  if (!images.length) {
    show('仅支持 JPG / PNG / GIF / WebP 等图片格式')
    return
  }
  if (images.length < list.length) {
    show(`已忽略 ${list.length - images.length} 个非图片文件`)
  }
  runImport(images)
}

/** 所有输入框常驻 DOM（1px 隐藏而非 display:none），选中图片后直接进入导入流程并清空 value */
function onPickedInput(e) {
  clearPickerTimer()
  pickerStuck.value = false
  const input = e.target
  const files = Array.from(input.files || [])
  input.value = ''
  if (files.length) importImages(files)
}

/**
 * 在用户手势的同步调用栈里直接点击常驻 input（避免动态创建/display:none 在部分 WebView 失效）：
 * - photos：accept="image/*"，Android 13+ 直达系统照片选择器（免相册权限）
 * - files：显式限定图片格式的文件管理器入口（不提供无 accept 的通用文件选择）
 * - camera：显式 capture，直接拍照
 */
function pickImages(mode = 'photos') {
  if (store.loading) return
  pickerStuck.value = false
  clearPickerTimer()
  let input = photoInput.value
  if (mode === 'camera') input = cameraInput.value
  else if (mode === 'files') input = imageFileInput.value
  if (!input) return
  input.value = ''
  try {
    input.click()
  } catch {
    pickerStuck.value = true
    return
  }
  if (isMobile || isStandalone) {
    const wait = isAndroid ? 2000 : 3000
    pickerTimer = setTimeout(() => {
      if (document.hidden) return
      pickerStuck.value = true
    }, wait)
  }
}

function pickFolder() {
  if (store.loading) return
  if (useDirPicker) {
    grantDirectory()
    return
  }
  folderInput.value?.click()
}

function onVisibilityChange() {
  if (document.hidden) clearPickerTimer()
}

// ---------- 导入流程 ----------
const dragging = ref(false)
const importing = ref(null) // { phase, index, total, name, imported, duplicated, duplicateImported, failed }
const importResult = ref(null)
const duplicateDialog = ref(null) // { files, hashes, duplicates }
const showImport = ref(false)
const importSheetRef = ref(null)
let cancelRequested = false

useDialogFocus(importSheetRef, {
  active: () => showImport.value,
  onClose: () => {
    showImport.value = false
  },
})

function openImport() {
  showImport.value = true
}

const progressPct = computed(() => {
  if (!importing.value?.total) return 0
  if (typeof importing.value.percent === 'number') {
    return Math.min(100, Math.round(importing.value.percent))
  }
  return Math.min(100, Math.round((importing.value.index / importing.value.total) * 100))
})

const STAGE_LABELS = {
  check: '校验重复',
  hash: '校验内容',
  derive: '生成派生图',
  write: '写入存储',
  meta: '读取元数据',
  done: '完成',
}
function stageLabel(stage) {
  return STAGE_LABELS[stage] || ''
}

function summary(r) {
  const parts = []
  if (r.cancelled) parts.push('已停止')
  if (r.imported) {
    parts.push(`导入 ${r.imported} 张${r.duplicateImported ? `（含重复导入 ${r.duplicateImported} 张）` : ''}`)
  }
  if (r.duplicated) parts.push(`跳过重复 ${r.duplicated} 张`)
  if (r.failed) parts.push(`失败 ${r.failed} 张`)
  if (r.quotaWarning) parts.push('存储余量可能不足')
  return parts.join(' · ') || '没有可导入的图片'
}

const duplicateMessage = computed(() => {
  const pending = duplicateDialog.value
  if (!pending) return ''
  const list = pending.duplicates
  const names = list.slice(0, 5).map((d) => d.name)
  const lines = []
  if (list.length === 1) {
    lines.push(`图片「${list[0].name}」已存在于当前导入列表中，是否仍要继续导入？`)
  } else {
    lines.push(`以下 ${list.length} 张图片已存在于当前导入列表中：`)
    for (const name of names) lines.push(`· ${name}`)
    if (list.length > names.length) lines.push(`…另有 ${list.length - names.length} 张`)
    lines.push('是否仍要继续导入？')
  }
  lines.push('确认继续后，重复图片会导入图库并标注为「重复导入」。')
  return lines.join('\n')
})

async function runImport(files) {
  const list = Array.from(files || [])
  if (!list.length || importing.value || duplicateDialog.value) return
  clearPickerTimer()
  pickerStuck.value = false
  importResult.value = null
  cancelRequested = false
  showImport.value = true
  importing.value = {
    phase: 'check',
    index: 0,
    total: list.length,
    name: '',
    imported: 0,
    duplicated: 0,
    duplicateImported: 0,
    failed: 0,
    stage: 'check',
    percent: 0,
  }
  store.ensurePersistentStorage().catch(() => undefined)
  let scan
  try {
    scan = await checkImportDuplicates(list, {
      onProgress: (p) => {
        importing.value = { ...p, phase: 'check' }
      },
      shouldStop: () => cancelRequested,
    })
  } catch (e) {
    importing.value = null
    cancelRequested = false
    show('重复校验失败：' + (e instanceof Error ? e.message : '未知错误'))
    return
  }
  if (scan.cancelled || cancelRequested) {
    importing.value = null
    cancelRequested = false
    show('已取消导入')
    return
  }
  if (scan.duplicates.length) {
    importing.value = null
    showImport.value = false
    duplicateDialog.value = {
      files: list,
      hashes: scan.hashes,
      duplicates: scan.duplicates,
    }
    return
  }
  await executeImport(list, { hashes: scan.hashes, allowDuplicates: false })
}

async function executeImport(files, { hashes = [], allowDuplicates = false } = {}) {
  cancelRequested = false
  showImport.value = true
  importing.value = {
    phase: 'import',
    index: 0,
    total: files.length,
    name: '',
    imported: 0,
    duplicated: 0,
    duplicateImported: 0,
    failed: 0,
    stage: 'hash',
    percent: 0,
  }
  try {
    const r = await store.importPicked(files, {
      hashes,
      allowDuplicates,
      onProgress: (p) => {
        importing.value = { ...p, phase: 'import' }
      },
      shouldStop: () => cancelRequested,
    })
    importResult.value = { ...r, total: files.length }
    show(summary(r))
    schedule()
  } catch (e) {
    show(e instanceof Error ? e.message : '导入失败')
  } finally {
    importing.value = null
    cancelRequested = false
  }
}

function cancelDuplicateImport() {
  if (!duplicateDialog.value) return
  duplicateDialog.value = null
  showImport.value = true
  show('已取消导入')
}

function confirmDuplicateImport() {
  const pending = duplicateDialog.value
  if (!pending) return
  duplicateDialog.value = null
  executeImport(pending.files, { hashes: pending.hashes, allowDuplicates: true })
}

function cancelImport() {
  cancelRequested = true
  show('正在停止导入…')
}

async function onDirectory(e) {
  const files = Array.from(e.target.files || [])
  e.target.value = ''
  if (files.length) importImages(files)
}

async function grantDirectory() {
  try {
    const handle = await navigator.showDirectoryPicker()
    const picked = await collectFromDirectory(handle)
    if (!picked.length) {
      show('文件夹里没有支持的图片')
      return
    }
    await runImport(picked.map((x) => x.file))
  } catch {
    // 用户取消
  }
}

function onDrop(e) {
  dragging.value = false
  if (importType.value !== 'image') return
  importImages(e.dataTransfer?.files)
}

function onDragLeave(e) {
  if (!e.currentTarget?.contains?.(e.relatedTarget)) dragging.value = false
}

function onPaste(e) {
  if (document.activeElement?.tagName === 'TEXTAREA' || document.activeElement?.tagName === 'INPUT') return
  const files = Array.from(e.clipboardData?.files || [])
  if (files.length) {
    e.preventDefault()
    importImages(files)
  }
}

// ---------- 搜索与范围筛选 ----------
const query = ref('')
const scope = ref('all') // all | favorite | candidate | trash
const selectedTags = ref([])
const tagOp = ref('or')
const sortBy = ref('auto') // auto | relevance | newest | oldest | takenAt | name
const dateFrom = ref('')
const dateTo = ref('')
const source = ref('')
const showFilter = ref(false)
const filterSheetRef = ref(null)
const results = ref([])
const loading = ref(false)
let timer = 0
let searchSeq = 0

useDialogFocus(filterSheetRef, {
  active: () => showFilter.value,
  onClose: () => {
    showFilter.value = false
  },
})

const counts = computed(() => ({
  all: store.images.length,
  favorite: store.images.filter((i) => i.isFavorite).length,
  candidate: store.images.filter((i) => i.captionStatus === 'candidate').length,
  trash: store.trash.length,
}))
const scopes = computed(() => [
  { key: 'all', label: '全部', count: counts.value.all },
  { key: 'favorite', label: '收藏', count: counts.value.favorite },
  { key: 'candidate', label: '待配文', count: counts.value.candidate },
  { key: 'trash', label: '回收站', count: counts.value.trash },
])

const conditionCount = computed(
  () =>
    selectedTags.value.length +
    [dateFrom.value, dateTo.value, source.value.trim()].filter(Boolean).length,
)
const filterCount = computed(() => conditionCount.value)
const hasAnyFilter = computed(
  () => !!query.value.trim() || conditionCount.value > 0 || sortBy.value !== 'auto',
)

function toTs(dateStr, endOfDay = false) {
  if (!dateStr) return undefined
  const d = new Date(`${dateStr}T${endOfDay ? '23:59:59.999' : '00:00:00'}`)
  return Number.isNaN(d.getTime()) ? undefined : d.getTime()
}

/** 回收站图片不在全文索引内：按与检索一致的条件在本地过滤、排序 */
async function searchTrash({ query: rawQuery, tagIds, tagOp: op, dateFrom: df, dateTo: dt, source: src, sort }) {
  await store.loadTrash()
  const list = store.trash
  if (!list.length) return []
  const keyword = String(rawQuery || '').trim().toLowerCase()
  const from = toTs(df, false)
  const to = toTs(dt, true)
  const srcText = String(src || '').trim().toLowerCase()
  const tagNameById = new Map(store.tags.map((t) => [t.id, String(t.name || '').toLowerCase()]))
  const needTags = tagIds.length > 0 || !!keyword
  let tagSets = new Map()
  if (needTags) {
    const entries = await Promise.all(list.map(async (img) => [img.id, await store.tagsForImage(img.id)]))
    tagSets = new Map(entries)
  }
  const matched = list.filter((img) => {
    const ids = tagSets.get(img.id) || []
    if (keyword) {
      const text = [
        img.caption,
        img.captionCandidate,
        img.originalName,
        ...ids.map((id) => tagNameById.get(id) || ''),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      if (!text.includes(keyword)) return false
    }
    if (tagIds.length) {
      const ok = op === 'and' ? tagIds.every((id) => ids.includes(id)) : tagIds.some((id) => ids.includes(id))
      if (!ok) return false
    }
    const importedAt = img.importedAt || 0
    if (from != null && importedAt < from) return false
    if (to != null && importedAt > to) return false
    if (srcText && !(img.sourceUrl || '').toLowerCase().includes(srcText)) return false
    return true
  })
  if (sort === 'oldest') return [...matched].sort((a, b) => (a.importedAt || 0) - (b.importedAt || 0))
  if (sort === 'takenAt') {
    return [...matched].sort(
      (a, b) => (b.takenAt || 0) - (a.takenAt || 0) || (b.importedAt || 0) - (a.importedAt || 0),
    )
  }
  if (sort === 'name') {
    return [...matched].sort((a, b) =>
      String(a.caption || a.originalName || '').localeCompare(
        String(b.caption || b.originalName || ''),
        'zh-Hans-CN',
      ),
    )
  }
  if (sort === 'newest') return [...matched].sort((a, b) => (b.importedAt || 0) - (a.importedAt || 0))
  return [...matched].sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0))
}

async function doSearch() {
  const seq = ++searchSeq
  loading.value = true
  try {
    const params = {
      query: query.value,
      tagIds: selectedTags.value,
      tagOp: tagOp.value,
      sort: sortBy.value === 'auto' ? undefined : sortBy.value,
      dateFrom: toTs(dateFrom.value, false),
      dateTo: toTs(dateTo.value, true),
      source: source.value,
    }
    let list
    if (scope.value === 'trash') {
      list = await searchTrash(params)
    } else {
      const ids = await store.searchImages({
        ...params,
        favoriteOnly: scope.value === 'favorite',
      })
      const byId = new Map(store.images.map((i) => [i.id, i]))
      list = ids.map((id) => byId.get(id)).filter(Boolean)
      if (scope.value === 'candidate') {
        list = list.filter((img) => img.captionStatus === 'candidate')
      }
    }
    if (seq !== searchSeq) return
    results.value = list
    resetPaging()
  } catch (e) {
    if (seq === searchSeq) show(e instanceof Error ? e.message : '搜索失败')
  } finally {
    if (seq === searchSeq) loading.value = false
  }
}

function schedule() {
  clearTimeout(timer)
  timer = window.setTimeout(doSearch, 220)
}

function toggleTag(id) {
  selectedTags.value = selectedTags.value.includes(id)
    ? selectedTags.value.filter((t) => t !== id)
    : [...selectedTags.value, id]
}

function clearFilterConditions() {
  selectedTags.value = []
  tagOp.value = 'or'
  dateFrom.value = ''
  dateTo.value = ''
  source.value = ''
}

function clearAll() {
  query.value = ''
  clearFilterConditions()
  sortBy.value = 'auto'
}

function setScope(next) {
  if (scope.value === next) return
  scope.value = next
  resetPaging()
  exitSelection()
  if (next === 'trash') store.loadTrash().catch(() => undefined)
}

// ---------- 渐进渲染 ----------
const {
  shown: visibleResults,
  hasMore,
  loadMore,
  reset: resetPaging,
} = useProgressiveList(results, { pageSize: 60 })
const moreBtn = ref(null)
useInfiniteSentinel(moreBtn, loadMore)

const emptyTitle = computed(() => {
  if (loading.value) return '正在搜索…'
  if (scope.value === 'trash') return counts.value.trash ? '没有匹配的回收站图片' : '回收站是空的'
  if (hasAnyFilter.value) return '没有匹配的图片'
  if (scope.value === 'favorite') return '还没有收藏的图片'
  if (scope.value === 'candidate') return '没有待确认的配文'
  return '还没有图片'
})
const emptyDesc = computed(() => {
  if (scope.value === 'trash') {
    return counts.value.trash ? '换个关键词，或清空筛选条件再试试。' : '删除的图片会先放进回收站，可随时恢复。'
  }
  if (hasAnyFilter.value) return '换个关键词，或减少筛选条件再试试。'
  if (scope.value === 'all') return '点击右上角「导入」，把本地图片导入图库后开始刷图。'
  return '切换范围或导入更多图片后再来看看。'
})

function playFrom(index) {
  if (!results.value.length || scope.value === 'trash') return
  store.startFeedFrom(results.value.map((i) => i.id), index)
  router.push('/')
}

// ---------- 批量选择 ----------
const selecting = ref(false)
const selectedIds = ref([])
const selectedSet = computed(() => new Set(selectedIds.value))
const allSelected = computed(
  () => results.value.length > 0 && selectedIds.value.length === results.value.length,
)

function toggleSelectMode() {
  selecting.value = !selecting.value
  selectedIds.value = []
}

function exitSelection() {
  selecting.value = false
  selectedIds.value = []
  showBatchTags.value = false
  confirmBatchDelete.value = false
}

function toggleSelect(id) {
  selectedIds.value = selectedIds.value.includes(id)
    ? selectedIds.value.filter((x) => x !== id)
    : [...selectedIds.value, id]
}

function selectAll() {
  selectedIds.value = allSelected.value ? [] : results.value.map((i) => i.id)
}

function onTileClick(img) {
  if (selecting.value) {
    toggleSelect(img.id)
    return
  }
  openDetail(img)
}

const confirmBatchDelete = ref(false)
const batchAllFav = computed(() => {
  const selected = store.images.filter((i) => selectedSet.value.has(i.id))
  return selected.length > 0 && selected.every((i) => i.isFavorite)
})

async function batchFavorite() {
  if (!selectedIds.value.length) return
  const allFav = batchAllFav.value
  try {
    await store.setFavoriteMany(selectedIds.value, !allFav)
    show(allFav ? '已取消收藏' : '已收藏所选图片')
    schedule()
  } catch (e) {
    show(e instanceof Error ? e.message : '操作失败')
  }
}

const showBatchTags = ref(false)
const batchTagIds = ref([])

async function openBatchTags() {
  if (!selectedIds.value.length) return
  const sets = await Promise.all(selectedIds.value.map((id) => store.tagsForImage(id)))
  batchTagIds.value = sets.length
    ? sets.reduce((acc, curr) => acc.filter((t) => curr.includes(t)))
    : []
  showBatchTags.value = true
}

async function toggleBatchTag(tagId) {
  const add = !batchTagIds.value.includes(tagId)
  try {
    await store.applyTagMany(selectedIds.value, tagId, add)
    batchTagIds.value = add
      ? [...batchTagIds.value, tagId]
      : batchTagIds.value.filter((t) => t !== tagId)
    schedule()
  } catch (e) {
    show(e instanceof Error ? e.message : '批量设置标签失败')
  }
}

async function batchDelete() {
  if (!selectedIds.value.length) return
  if (!confirmBatchDelete.value) {
    confirmBatchDelete.value = true
    return
  }
  const n = selectedIds.value.length
  try {
    await store.softDeleteMany(selectedIds.value)
    exitSelection()
    show(`已将 ${n} 张移入回收站`)
    schedule()
  } catch (e) {
    show(e instanceof Error ? e.message : '批量删除失败')
  }
}

function goTags() {
  router.push('/tags')
}

// ---------- 单图管理 ----------
const active = ref(null)
const activeTags = ref([])
const activeSource = ref('')
const draft = ref('')
const confirmAction = ref('') // '' | 'trash' | 'purge'
const isTrashActive = computed(() => !!active.value?.isDeleted)
// 管理弹层预览直接读取原图，避免二次压缩发虚
const activePath = computed(
  () => active.value?.fileHandle || active.value?.thumbMedium || '',
)
const { url: activeUrl } = useImageUrl(activePath)
const activeIndex = computed(() =>
  active.value ? results.value.findIndex((i) => i.id === active.value.id) : -1,
)

function findImage(id) {
  return store.images.find((i) => i.id === id) || store.trash.find((i) => i.id === id) || null
}

async function openDetail(img) {
  active.value = img
  draft.value = img.caption || img.captionCandidate || ''
  activeSource.value = img.sourceUrl || ''
  confirmAction.value = ''
  activeTags.value = await store.tagsForImage(img.id)
}

function closeDetail() {
  active.value = null
  confirmAction.value = ''
}

function playFromDetail() {
  const index = activeIndex.value
  if (index < 0) return
  closeDetail()
  playFrom(index)
}

async function saveSource() {
  if (!active.value) return
  try {
    await store.updateSource(active.value.id, activeSource.value)
    active.value = findImage(active.value.id)
    show('来源已保存')
    schedule()
  } catch (e) {
    show(e instanceof Error ? e.message : '保存失败')
  }
}

async function saveCaption() {
  if (!active.value) return
  await store.confirmCaption(active.value.id, draft.value)
  active.value = findImage(active.value.id)
  show('配文已保存')
  schedule()
}

async function toggleFav() {
  if (!active.value) return
  try {
    await store.toggleFavorite(active.value.id)
    active.value = findImage(active.value.id)
    schedule()
  } catch (e) {
    show(e instanceof Error ? e.message : '操作失败')
  }
}

async function toggleActiveTag(tagId) {
  if (!active.value) return
  const next = activeTags.value.includes(tagId)
    ? activeTags.value.filter((t) => t !== tagId)
    : [...activeTags.value, tagId]
  activeTags.value = next
  await store.setImageTags(active.value.id, next)
  schedule()
}

async function moveToTrash() {
  if (!active.value) return
  if (confirmAction.value !== 'trash') {
    confirmAction.value = 'trash'
    return
  }
  await store.softDelete(active.value.id)
  active.value = null
  confirmAction.value = ''
  show('已移入回收站')
  schedule()
}

async function restore() {
  if (!active.value) return
  await store.restoreImage(active.value.id)
  active.value = null
  confirmAction.value = ''
  show('已恢复')
  schedule()
}

async function purge() {
  if (!active.value) return
  if (confirmAction.value !== 'purge') {
    confirmAction.value = 'purge'
    return
  }
  await store.purgeImage(active.value.id)
  active.value = null
  confirmAction.value = ''
  show('已彻底删除')
  schedule()
}

function fmtSize(bytes) {
  if (!bytes) return '—'
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function onKeydown(e) {
  if (e.key !== 'Escape') return
  if (active.value) closeDetail()
  else if (showBatchTags.value) showBatchTags.value = false
  else if (selecting.value) exitSelection()
}

const batchSheetRef = ref(null)
const detailSheetRef = ref(null)
useDialogFocus(batchSheetRef, {
  active: () => showBatchTags.value,
  onClose: () => {
    showBatchTags.value = false
  },
})
useDialogFocus(detailSheetRef, {
  active: () => !!active.value,
  onClose: closeDetail,
})

// 导入与编辑期间不自动刷新，避免中断长任务或丢失草稿
useCriticalTask('importing', () => !!importing.value || !!duplicateDialog.value)
useCriticalTask('editing', () => !!active.value || showBatchTags.value || selecting.value)

watch(
  [query, selectedTags, tagOp, sortBy, dateFrom, dateTo, source, scope],
  schedule,
  { deep: true },
)
watch(() => store.images, () => schedule())

onMounted(async () => {
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('paste', onPaste)
  window.addEventListener('keydown', onKeydown)
  try {
    await store.initialize()
  } catch {
    /* 初始化错误由 App 统一提示 */
  }
  await store.loadTrash().catch(() => undefined)
  const preset = store.consumePendingSearch()
  if (preset?.tagIds?.length) {
    selectedTags.value = preset.tagIds.filter((id) => store.tags.some((t) => t.id === id))
  }
  await doSearch()
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('paste', onPaste)
  window.removeEventListener('keydown', onKeydown)
  clearPickerTimer()
  clearTimeout(timer)
})
</script>

<template>
  <div
    class="page library-page"
    @dragover.prevent="dragging = true"
    @dragleave="onDragLeave"
    @drop.prevent="onDrop"
  >
    <div class="page-head sub-head">
      <div class="head-left">
        <button
          class="back-btn"
          type="button"
          aria-label="打开二级菜单"
          :aria-expanded="menuOpen"
          @click="openMenu"
        >
          <AppIcon name="arrowLeft" :size="18" />
        </button>
        <div class="head-title">
          <h1>图库</h1>
          <div class="sub">共 {{ counts.all }} 张 · 待确认配文 {{ counts.candidate }} 张</div>
        </div>
      </div>
      <div class="head-actions">
        <button class="btn sm import-trigger" :class="{ outline: importing }" type="button" @click="openImport">
          <AppIcon :name="importing ? 'spinner' : 'plus'" :size="15" :class="{ spin: !!importing }" />
          {{ importing ? `${progressPct}%` : '导入' }}
        </button>
        <button
          v-if="scope !== 'trash' && store.images.length"
          class="btn sm"
          :class="selecting ? 'ghost' : 'outline'"
          type="button"
          @click="toggleSelectMode"
        >
          <AppIcon :name="selecting ? 'close' : 'check'" :size="15" />
          {{ selecting ? '退出' : '管理' }}
        </button>
      </div>
    </div>

    <div class="search-row">
      <div class="search-box">
        <AppIcon name="search" :size="18" />
        <input v-model="query" placeholder="搜索配文 / 标签 / 文件名" enterkeyhint="search" aria-label="搜索图库" />
        <button v-if="query" class="clear" type="button" aria-label="清空搜索" @click="query = ''">
          <AppIcon name="close" :size="14" />
        </button>
      </div>
      <button
        class="filter-trigger"
        :class="{ on: filterCount > 0 || showFilter }"
        type="button"
        aria-label="筛选"
        @click="showFilter = true"
      >
        <AppIcon name="filter" :size="18" />
        <span v-if="filterCount" class="filter-badge">{{ filterCount }}</span>
      </button>
    </div>

    <div class="chips scroll scope-row" aria-label="范围">
      <button
        v-for="s in scopes"
        :key="s.key"
        class="chip"
        :class="{ on: scope === s.key }"
        type="button"
        @click="setScope(s.key)"
      >
        {{ s.label }} {{ s.count }}
      </button>
    </div>

    <div v-if="store.tags.length" class="chips scroll tag-row" aria-label="标签筛选">
      <button
        v-for="t in store.tags"
        :key="t.id"
        class="chip"
        :class="{ on: selectedTags.includes(t.id) }"
        type="button"
        @click="toggleTag(t.id)"
      >
        <span class="dot" :style="{ background: t.color }"></span>
        {{ t.name }}
      </button>
      <RouterLink to="/tags" class="chip manage-chip">管理标签</RouterLink>
    </div>

    <div v-if="selectedTags.length > 1" class="tagop-row">
      <span>标签匹配方式</span>
      <div class="seg">
        <button type="button" :class="{ on: tagOp === 'or' }" @click="tagOp = 'or'">任一标签</button>
        <button type="button" :class="{ on: tagOp === 'and' }" @click="tagOp = 'and'">全部标签</button>
      </div>
    </div>

    <div class="result-bar">
      <div class="result-left">
        <span>{{ loading ? '正在搜索…' : `${results.length} 张结果` }}</span>
        <button
          v-if="results.length && scope !== 'trash'"
          class="link-btn accent play-all"
          type="button"
          @click="playFrom(0)"
        >
          <AppIcon name="play" :size="13" />
          从这里刷图
        </button>
      </div>
      <div class="result-right">
        <button v-if="hasAnyFilter" class="link-btn clear-all" type="button" @click="clearAll">
          清空条件
        </button>
        <select v-model="sortBy" class="sort-select" aria-label="排序方式">
          <option value="auto">默认排序</option>
          <option value="relevance">相关度优先</option>
          <option value="newest">最新导入</option>
          <option value="oldest">最早导入</option>
          <option value="takenAt">拍摄时间</option>
          <option value="name">名称</option>
        </select>
      </div>
    </div>

    <template v-if="visibleResults.length">
      <div class="media-grid">
        <div
          v-for="(img, idx) in visibleResults"
          :key="img.id"
          class="media-cell"
          @click="onTileClick(img)"
        >
          <ImageTile
            :image="img"
            :selectable="selecting && scope !== 'trash'"
            :selected="selectedSet.has(img.id)"
            :playable="scope !== 'trash'"
            @play="playFrom(idx)"
          />
        </div>
      </div>
      <button
        v-if="hasMore"
        ref="moreBtn"
        class="btn ghost sm block more-btn"
        type="button"
        @click="loadMore"
      >
        加载更多（已显示 {{ visibleResults.length }} / {{ results.length }}）
      </button>
    </template>
    <div v-else class="empty-state">
      <span class="es-icon">
        <AppIcon :name="scope === 'trash' ? 'trash' : loading ? 'search' : 'image'" :size="26" />
      </span>
      <h3>{{ emptyTitle }}</h3>
      <p>{{ emptyDesc }}</p>
      <button v-if="hasAnyFilter" class="btn ghost" type="button" @click="clearAll">
        清空筛选条件
      </button>
      <button v-else-if="scope !== 'all'" class="btn ghost" type="button" @click="setScope('all')">
        查看全部
      </button>
      <button v-else-if="!store.images.length" class="btn" type="button" @click="openImport">
        导入图片
      </button>
    </div>

    <!-- 批量操作栏 -->
    <Transition name="batchbar">
      <div v-if="selecting" class="batchbar">
        <div class="batch-left">
          <button class="batch-btn" type="button" @click="selectAll">
            <AppIcon name="check" :size="18" />
            <span>{{ allSelected ? '取消全选' : '全选' }}</span>
          </button>
          <span class="batch-count">已选 {{ selectedIds.length }}</span>
        </div>
        <div class="batch-right">
          <LikeHeart
            class="batch-btn"
            :active="batchAllFav"
            :size="18"
            :disabled="!selectedIds.length"
            @toggle="batchFavorite"
          >
            <span>收藏</span>
          </LikeHeart>
          <button class="batch-btn" type="button" :disabled="!selectedIds.length" @click="openBatchTags">
            <AppIcon name="tag" :size="18" />
            <span>标签</span>
          </button>
          <button
            class="batch-btn danger"
            type="button"
            :disabled="!selectedIds.length"
            @click="batchDelete"
          >
            <AppIcon name="trash" :size="18" />
            <span>{{ confirmBatchDelete ? '确认删除' : '删除' }}</span>
          </button>
        </div>
      </div>
    </Transition>

    <!-- 筛选面板 -->
    <div v-if="showFilter" class="sheet-mask" @click.self="showFilter = false">
      <div
        ref="filterSheetRef"
        class="sheet filter-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="filter-sheet-title"
        tabindex="-1"
      >
        <div class="sheet-grabber"></div>
        <div class="sheet-head">
          <span id="filter-sheet-title" class="sheet-title">筛选</span>
          <button class="sheet-close" type="button" aria-label="关闭" @click="showFilter = false">
            <AppIcon name="close" :size="16" />
          </button>
        </div>

        <div v-if="store.tags.length" class="sheet-section">
          <div class="sheet-label">标签（可多选）</div>
          <div class="chips">
            <button
              v-for="t in store.tags"
              :key="t.id"
              class="chip"
              :class="{ on: selectedTags.includes(t.id) }"
              type="button"
              @click="toggleTag(t.id)"
            >
              <span class="dot" :style="{ background: t.color }"></span>
              {{ t.name }}
            </button>
          </div>
          <div v-if="selectedTags.length > 1" class="tagop-line">
            <span>匹配方式</span>
            <div class="seg">
              <button type="button" :class="{ on: tagOp === 'or' }" @click="tagOp = 'or'">任一标签</button>
              <button type="button" :class="{ on: tagOp === 'and' }" @click="tagOp = 'and'">全部标签</button>
            </div>
          </div>
        </div>

        <div class="sheet-section">
          <div class="sheet-label">导入时间范围</div>
          <div class="date-grid">
            <label class="adv-field">
              <span>起始日期</span>
              <input v-model="dateFrom" type="date" />
            </label>
            <label class="adv-field">
              <span>结束日期</span>
              <input v-model="dateTo" type="date" />
            </label>
          </div>
        </div>

        <div class="sheet-section">
          <div class="sheet-label">来源链接包含</div>
          <input v-model="source" placeholder="域名 / 链接片段" enterkeyhint="search" />
        </div>

        <div class="sheet-actions">
          <button
            class="btn ghost"
            type="button"
            :disabled="conditionCount === 0"
            @click="clearFilterConditions"
          >
            清空条件
          </button>
          <button class="btn" type="button" @click="showFilter = false">
            查看 {{ loading ? '…' : `${results.length} 张结果` }}
          </button>
        </div>
      </div>
    </div>

    <!-- 导入面板 -->
    <div v-if="showImport" class="sheet-mask" @click.self="showImport = false">
      <div
        ref="importSheetRef"
        class="sheet import-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-sheet-title"
        tabindex="-1"
      >
        <div class="sheet-grabber"></div>
        <div class="sheet-head">
          <span id="import-sheet-title" class="sheet-title">导入</span>
          <button class="sheet-close" type="button" aria-label="关闭" @click="showImport = false">
            <AppIcon name="close" :size="16" />
          </button>
        </div>

        <div class="import-tabs" role="tablist" aria-label="导入类型">
          <button
            v-for="tab in IMPORT_TABS"
            :key="tab.key"
            type="button"
            role="tab"
            class="import-tab"
            :class="{ on: importType === tab.key }"
            :aria-selected="importType === tab.key"
            @click="setImportType(tab.key)"
          >
            <AppIcon :name="tab.icon" :size="15" />
            {{ tab.label }}
            <span v-if="tab.badge" class="tab-badge">{{ tab.badge }}</span>
          </button>
        </div>

        <template v-if="importType === 'image'">
          <div
            class="import-main"
            role="button"
            tabindex="0"
            @click="pickImages('photos')"
            @keydown.enter="pickImages('photos')"
            @keydown.space.prevent="pickImages('photos')"
          >
            <span class="import-icon"><AppIcon name="imagePlus" :size="26" /></span>
            <div class="import-text">
              <h3>{{ store.loading ? '导入中…' : '导入图片' }}</h3>
              <p>点击选择 · 拖拽到这里 · 桌面端支持 Ctrl+V 粘贴（仅限 JPG / PNG / GIF / WebP 等图片）</p>
            </div>
            <button class="btn" type="button" :disabled="store.loading" @click.stop="pickImages('photos')">
              选择图片
            </button>
          </div>

          <div class="import-foot">
            <button v-if="!isMobile" class="link-btn" type="button" :disabled="store.loading" @click="pickFolder">
              <AppIcon name="folder" :size="15" />
              选择文件夹
            </button>
            <button v-else class="link-btn" type="button" :disabled="store.loading" @click="pickImages('files')">
              <AppIcon name="folder" :size="15" />
              文件管理器选图
            </button>
            <span class="foot-note">图片只保存在本机浏览器，不会上传</span>
          </div>
        </template>

        <!-- 视频导入占位：保留 Tab 入口与切换状态，后续迭代在此接入视频选择、预览与导入逻辑 -->
        <div v-else class="import-placeholder" role="tabpanel" aria-label="视频导入">
          <span class="import-icon placeholder-icon"><AppIcon name="play" :size="26" /></span>
          <div class="import-text">
            <h3>导入视频</h3>
            <p>视频导入功能待开发，后续版本将支持视频选择、预览与导入</p>
          </div>
          <span class="pill-disabled">待开发</span>
        </div>

        <!-- 导入进度 -->
        <div v-if="importing" class="import-progress">
          <div class="spread ip-head">
            <b>{{ importing.phase === 'check' ? `正在校验 ${importing.index} / ${importing.total}` : `正在导入 ${importing.index} / ${importing.total}` }}</b>
            <button v-if="!cancelRequested" class="link-btn" type="button" @click.stop="cancelImport">停止</button>
            <span v-else class="muted small">正在停止…</span>
          </div>
          <div class="ip-bar"><i :style="{ width: progressPct + '%' }"></i></div>
          <p class="ip-name">{{ importing.name }}<template v-if="importing.stage"> · {{ stageLabel(importing.stage) }}</template></p>
          <p v-if="importing.phase === 'check'" class="ip-stats">正在比对图片内容哈希与已导入图库…</p>
          <p v-else class="ip-stats">
            已导入 {{ importing.imported }} · 重复导入 {{ importing.duplicateImported || 0 }} · 跳过重复 {{ importing.duplicated }} · 失败 {{ importing.failed }}
          </p>
        </div>

        <!-- 导入结果（仅异常或空间提醒时展开） -->
        <div
          v-if="importResult && (importResult.failed || importResult.cancelled || importResult.quotaWarning)"
          class="import-result"
        >
          <div class="spread">
            <b>{{ summary(importResult) }}</b>
            <button class="link-btn" type="button" @click="importResult = null">关闭</button>
          </div>
          <p v-if="importResult.quotaWarning" class="muted small">
            当前浏览器剩余空间可能不足以完成全部导入，建议先导出备份或清理部分图片。
          </p>
          <ul v-if="importResult.errors.length">
            <li v-for="err in importResult.errors.slice(0, 5)" :key="err">{{ err }}</li>
          </ul>
          <p v-if="importResult.errors.length > 5" class="muted small">
            另有 {{ importResult.errors.length - 5 }} 条未显示
          </p>
        </div>

        <p v-if="pickerStuck" class="warn">
          点击后没有弹出选择窗口：可直接用下面的免权限方式选图，或到 Chrome 打开本站：
          <span class="warn-actions">
            <button class="link-btn" type="button" :disabled="store.loading" @click="pickImages('files')">
              文件管理器选图（无需相册权限）
            </button>
            <button class="link-btn" type="button" :disabled="store.loading" @click="pickImages('camera')">
              拍照导入
            </button>
            <a v-if="isAndroid && chromeOpenUrl" class="link-btn" :href="chromeOpenUrl">
              在 Chrome 中打开
            </a>
          </span>
          如需开启相册权限：安装版权限由 Chrome 管理，请打开 Chrome → ⋮ → 设置 → 网站设置 → 照片和视频，
          允许本站点；若系统设置中存在「应用信息 → 权限」也可开启。数据只保存在当前浏览器内。
        </p>

        <p class="muted small import-tip">
          重复图片会先做内容哈希校验，弹窗确认后才继续导入；导入过程中可关闭面板，图库页头「导入」按钮会继续显示进度。
        </p>
      </div>
    </div>

    <!-- 批量标签弹层 -->
    <div v-if="showBatchTags" class="sheet-mask" @click.self="showBatchTags = false">
      <div
        ref="batchSheetRef"
        class="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="batch-tag-title"
        tabindex="-1"
      >
        <div class="sheet-grabber"></div>
        <div class="sheet-head">
          <span id="batch-tag-title" class="sheet-title">为 {{ selectedIds.length }} 张图片设置标签</span>
          <button class="sheet-close" aria-label="关闭" @click="showBatchTags = false">
            <AppIcon name="close" :size="16" />
          </button>
        </div>
        <div v-if="store.tags.length" class="chips">
          <button
            v-for="t in store.tags"
            :key="t.id"
            class="chip"
            :class="{ on: batchTagIds.includes(t.id) }"
            type="button"
            @click="toggleBatchTag(t.id)"
          >
            <span class="dot" :style="{ background: t.color }"></span>
            {{ t.name }}
          </button>
        </div>
        <div v-else class="empty-state" style="padding: 24px 0">
          <p>还没有标签，先去「标签」页创建。</p>
          <button class="btn ghost sm" type="button" @click="goTags">去创建</button>
        </div>
        <p class="muted small tag-tip">已高亮的标签表示所选图片都拥有，点击可批量添加 / 移除。</p>
      </div>
    </div>

    <!-- 单图管理弹层 -->
    <div v-if="active" class="sheet-mask" @click.self="closeDetail">
      <div
        ref="detailSheetRef"
        class="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="library-detail-title"
        tabindex="-1"
      >
        <div class="sheet-grabber"></div>
        <div class="sheet-head">
          <span id="library-detail-title" class="sheet-title">{{ isTrashActive ? '回收站中的图片' : '图片管理' }}</span>
          <button class="sheet-close" aria-label="关闭" @click="closeDetail">
            <AppIcon name="close" :size="16" />
          </button>
        </div>

        <img v-if="activeUrl" :src="activeUrl" class="preview" :alt="active.originalName" />
        <p class="muted small meta">
          {{ active.originalName }} · {{ active.width }}×{{ active.height }} · {{ fmtSize(active.size) }}
        </p>

        <template v-if="!isTrashActive">
          <textarea v-model="draft" rows="3" placeholder="写点配文…"></textarea>
          <div class="row wrap" style="margin-top: 8px">
            <button class="btn sm" type="button" @click="saveCaption">保存配文</button>
            <LikeHeart
              class="btn sm ghost"
              :active="!!active.isFavorite"
              :size="15"
              @toggle="toggleFav"
            >
              {{ active.isFavorite ? '已喜欢' : '喜欢' }}
            </LikeHeart>
            <button
              v-if="activeIndex >= 0"
              class="btn sm ghost"
              type="button"
              @click="playFromDetail"
            >
              <AppIcon name="play" :size="14" />
              从这里刷图
            </button>
            <span v-if="active.captionStatus === 'candidate'" class="candidate-tip">候选配文待确认</span>
          </div>

          <div class="sheet-section">
            <div class="sheet-label">标签</div>
            <div v-if="store.tags.length" class="chips">
              <button
                v-for="t in store.tags"
                :key="t.id"
                class="chip"
                :class="{ on: activeTags.includes(t.id) }"
                type="button"
                @click="toggleActiveTag(t.id)"
              >
                <span class="dot" :style="{ background: t.color }"></span>
                {{ t.name }}
              </button>
            </div>
            <p v-else class="muted small">还没有标签，去「标签」页创建。</p>
          </div>

          <div class="sheet-section">
            <div class="sheet-label">来源链接（可选，用于来源筛选与追溯）</div>
            <div class="source-row">
              <input v-model="activeSource" placeholder="https://…" enterkeyhint="done" />
              <button class="btn sm ghost" type="button" @click="saveSource">保存</button>
            </div>
          </div>

          <div v-if="confirmAction === 'trash'" class="confirm-bar">
            <span>确定删除？可在回收站恢复。</span>
            <div class="row">
              <button class="btn sm danger" type="button" @click="moveToTrash">确定删除</button>
              <button class="btn sm ghost" type="button" @click="confirmAction = ''">取消</button>
            </div>
          </div>
          <button v-else class="btn danger block" style="margin-top: 18px" type="button" @click="moveToTrash">
            <AppIcon name="trash" :size="16" />
            删除（移入回收站）
          </button>
        </template>

        <template v-else>
          <button class="btn block" type="button" @click="restore">
            <AppIcon name="refresh" :size="16" />
            恢复图片
          </button>
          <div v-if="confirmAction === 'purge'" class="confirm-bar">
            <span>彻底删除后不可恢复（含原图与缩略图）。</span>
            <div class="row">
              <button class="btn sm danger" type="button" @click="purge">确定彻底删除</button>
              <button class="btn sm ghost" type="button" @click="confirmAction = ''">取消</button>
            </div>
          </div>
          <button v-else class="btn danger block" style="margin-top: 8px" type="button" @click="purge">
            <AppIcon name="trash" :size="16" />
            彻底删除（不可恢复）
          </button>
        </template>
      </div>
    </div>

    <!-- 导入重复确认：仅在触发导入时出现，取消则放弃本次导入 -->
    <ConfirmDialog
      :open="!!duplicateDialog"
      title="检测到重复图片"
      :message="duplicateMessage"
      cancel-text="取消导入"
      confirm-text="确认继续导入"
      @cancel="cancelDuplicateImport"
      @confirm="confirmDuplicateImport"
    />

    <!-- 常驻隐藏输入框：保持 1px 隐藏而非 display:none，不随导入面板开合销毁 -->
    <input
      v-if="!useDirPicker && !isMobile"
      ref="folderInput"
      class="file-input"
      type="file"
      :accept="PHOTO_ACCEPT"
      webkitdirectory
      directory
      multiple
      @change="onDirectory"
    />
    <input ref="photoInput" class="file-input" type="file" :accept="PHOTO_ACCEPT" multiple @change="onPickedInput" />
    <input ref="imageFileInput" class="file-input" type="file" :accept="IMAGE_FILE_ACCEPT" multiple @change="onPickedInput" />
    <input ref="cameraInput" class="file-input" type="file" :accept="PHOTO_ACCEPT" capture="environment" @change="onPickedInput" />

    <!-- 拖拽导入遮罩 -->
    <div v-if="dragging && importType === 'image'" class="drop-overlay" aria-hidden="true">
      <AppIcon name="imagePlus" :size="32" />
      <b>松开导入图片</b>
      <span>仅支持 JPG / PNG / GIF / WebP 等图片格式</span>
    </div>
  </div>
</template>

<style scoped>
.library-page { padding-bottom: calc(var(--safe-bottom) + 96px); }
.head-title { min-width: 0; }
.head-title .sub { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.head-actions { flex: none; }
.import-trigger .spin { animation: import-spin 0.9s linear infinite; }
@keyframes import-spin { to { transform: rotate(360deg); } }

/* 搜索与筛选 */
.search-row { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
.search-row .search-box { flex: 1; min-width: 0; }
.filter-trigger {
  position: relative;
  flex: none;
  width: 46px;
  height: 46px;
  display: grid;
  place-items: center;
  padding: 0;
  border-radius: 14px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  color: var(--text-2);
  transition: color 0.15s ease, border-color 0.15s ease, background 0.15s ease;
}
.filter-trigger:active { background: var(--surface-3); transform: scale(0.96); }
.filter-trigger.on { color: var(--accent-2); border-color: rgba(255, 45, 85, 0.38); background: var(--accent-soft); }
.filter-badge {
  position: absolute;
  top: -5px;
  right: -5px;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  display: grid;
  place-items: center;
  border-radius: 999px;
  background: var(--accent);
  border: 2px solid var(--bg-page);
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
}
.scope-row { margin: 0 0 8px; }
.tag-row { margin: 0 0 8px; }
.dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
.manage-chip {
  border-style: dashed;
  border-color: rgba(255, 45, 85, 0.4);
  background: transparent;
  color: var(--accent-2);
}
.tagop-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 0 0 8px;
  font-size: 12px;
  color: var(--text-3);
}
.tagop-row .seg button { padding: 5px 10px; font-size: 11.5px; }
.result-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 2px 0 10px;
  font-size: 12px;
  color: var(--text-3);
}
.result-left { display: flex; align-items: center; gap: 10px; min-width: 0; flex-wrap: wrap; }
.result-right { display: flex; align-items: center; gap: 8px; flex: none; }
.play-all { color: var(--accent-2); font-weight: 600; }
.play-all .app-icon { flex: none; }
.clear-all { color: var(--text-3); }
.sort-select {
  width: auto;
  min-width: 96px;
  padding: 6px 9px;
  border-radius: 999px;
  font-size: 12px;
  background: var(--surface-2);
}
.more-btn { margin-top: 10px; }
.small { font-size: 12px; }

/* 导入面板 */
.import-sheet { padding-bottom: calc(18px + var(--safe-bottom)); }
.import-tabs {
  display: flex;
  gap: 6px;
  margin-bottom: 8px;
  padding-bottom: 8px;
  border-bottom: 1px dashed var(--line);
}
.import-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 11px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: var(--text-3);
  font-size: 12.5px;
}
.import-tab.on {
  background: var(--accent-soft);
  border-color: rgba(255, 45, 85, 0.35);
  color: var(--text);
}
.tab-badge {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 999px;
  background: var(--surface-3);
  color: var(--text-2);
}
.import-placeholder {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 6px;
}
.import-placeholder .placeholder-icon { color: var(--text-3); background: var(--surface-3); }
.pill-disabled {
  flex: none;
  font-size: 11px;
  padding: 5px 9px;
  border-radius: 999px;
  background: var(--surface-3);
  color: var(--text-3);
}
.import-main {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 6px 10px;
  cursor: pointer;
  border-radius: 12px;
}
.import-main:focus-visible { outline: 2px solid rgba(255, 45, 85, 0.6); outline-offset: 2px; }
.import-icon {
  flex: none;
  width: 46px;
  height: 46px;
  display: grid;
  place-items: center;
  border-radius: 14px;
  color: var(--accent);
  background: var(--accent-soft);
}
.import-text { flex: 1; min-width: 0; }
.import-text h3 { margin: 0 0 3px; font-size: 15.5px; color: var(--text); }
.import-text p { margin: 0; font-size: 12px; color: var(--text-3); line-height: 1.5; }
.import-main .btn { flex: none; }
.import-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 6px 2px;
  border-top: 1px dashed var(--line);
  margin-top: 2px;
}
.foot-note { font-size: 11.5px; color: var(--text-3); }
.file-input {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: 0;
  border: 0;
  opacity: 0;
  pointer-events: none;
  overflow: hidden;
}
.import-progress {
  margin-top: 10px;
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--surface-2);
  border: 1px solid var(--line);
}
.ip-head { font-size: 12.5px; }
.ip-bar {
  height: 5px;
  border-radius: 999px;
  background: var(--surface-3);
  overflow: hidden;
  margin: 9px 0 7px;
}
.ip-bar i {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--accent), var(--accent-2));
  transition: width 0.2s ease;
}
.ip-name { margin: 0 0 3px; font-size: 12px; color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ip-stats { margin: 0; font-size: 11.5px; color: var(--text-3); }
.import-result {
  margin-top: 10px;
  padding: 10px 12px;
  border-radius: 12px;
  background: rgba(255, 176, 32, 0.08);
  border: 1px solid rgba(255, 176, 32, 0.28);
  font-size: 12.5px;
}
.import-result ul { margin: 8px 0 0; padding-left: 16px; color: var(--text-2); }
.import-result li { margin-bottom: 3px; word-break: break-all; }
.warn {
  margin: 10px 0 0;
  padding: 9px 11px;
  border-radius: 10px;
  font-size: 12px;
  line-height: 1.6;
  color: #ffcf7a;
  background: rgba(255, 176, 32, 0.1);
  border: 1px solid rgba(255, 176, 32, 0.35);
}
.warn-actions { display: flex; flex-wrap: wrap; gap: 6px 14px; margin: 6px 0; }
.warn .link-btn { color: #ffcf7a; font-size: 12px; text-decoration: underline; }
.warn .link-btn:disabled { opacity: 0.5; }
.import-tip { margin: 12px 0 0; }

/* 筛选面板 */
.filter-sheet { padding-bottom: calc(18px + var(--safe-bottom)); }
.date-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.adv-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.adv-field span { font-size: 11.5px; color: var(--text-3); }
.adv-field input { padding: 8px 10px; font-size: 12.5px; border-radius: 9px; }
.tagop-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 10px;
  font-size: 12px;
  color: var(--text-3);
}
.tagop-line .seg button { padding: 5px 10px; font-size: 11.5px; }
.sheet-actions { display: flex; gap: 8px; margin-top: 16px; }
.sheet-actions .btn { flex: 1; }

/* 批量栏 */
.batchbar {
  position: fixed;
  left: var(--bottom-inset);
  right: var(--bottom-inset);
  bottom: calc(var(--safe-bottom) + 10px);
  max-width: var(--bottom-max-w);
  margin: 0 auto;
  min-height: var(--tabbar-h);
  z-index: 80;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--bottom-radius);
  background: rgba(24, 24, 30, 0.97);
  border: 1px solid var(--line-strong);
  box-shadow: var(--shadow-lg);
}
.batch-left, .batch-right { display: flex; align-items: center; gap: 4px; }
.batch-count { font-size: var(--bottom-font-md); color: var(--text-3); margin-left: 4px; }
.batch-btn {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  min-width: 48px;
  padding: 6px 6px 4px;
  border: none;
  border-radius: 10px;
  background: transparent;
  color: var(--text-2);
  font-size: var(--bottom-font-nav);
}
.batch-btn:active { background: var(--surface-3); }
.batch-btn.danger { color: #ff879b; }
.batch-btn:disabled { opacity: 0.4; }
.batchbar-enter-active, .batchbar-leave-active { transition: opacity 0.18s ease, transform 0.18s ease; }
.batchbar-enter-from, .batchbar-leave-to { opacity: 0; transform: translateY(12px); }

/* 弹层内容 */
.preview { width: 100%; max-height: 48vh; object-fit: contain; background: #000; border-radius: 12px; display: block; }
.meta { margin: 10px 0; }
.candidate-tip { font-size: 11px; color: #ff9aab; }
.tag-tip { margin: 10px 0 0; }
.source-row { display: flex; gap: 8px; }
.source-row input { flex: 1; min-width: 0; }
.source-row .btn { flex: none; }

.drop-overlay {
  position: fixed;
  inset: 0;
  z-index: 130;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  background: rgba(10, 10, 13, 0.86);
  border: 2px dashed rgba(255, 45, 85, 0.55);
  color: var(--text);
  pointer-events: none;
}
.drop-overlay .app-icon { color: var(--accent); }
.drop-overlay b { font-size: 17px; font-weight: 700; }
.drop-overlay span { font-size: 12.5px; color: var(--text-3); }

@media (max-width: 480px) {
  .import-main .btn { display: none; }
  .import-main { padding-right: 2px; }
}
</style>
