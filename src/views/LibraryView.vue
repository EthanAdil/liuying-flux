<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import { useImageUrl } from '@/composables/useImageUrl'
import { useDialogFocus } from '@/composables/useDialogFocus'
import { useInfiniteSentinel, useProgressiveList } from '@/composables/useProgressiveList'
import {
  checkImportDuplicates,
  classifyPickedFiles,
  collectFromDirectory,
  estimateImportBytes,
} from '@/services/importer'
import ImageTile from '@/components/ImageTile.vue'
import AppIcon from '@/components/AppIcon.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import LikeHeart from '@/components/LikeHeart.vue'
import { useCriticalTask } from '@/composables/useCriticalTask'

const store = useAppStore()
const { show } = useToast()

// 能力检测：移动端 webkitdirectory 不可用（Android Chrome 选目录会退化为单文件甚至崩溃，
// iOS 无效），showDirectoryPicker 在移动端也抛 NotSupportedError。
const UA = navigator.userAgent
const isMobile = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(UA)
const isAndroid = /Android/i.test(UA)
// Android 13+ 系统照片选择器无需「照片和视频」权限，但部分 PWA/WebView 缺少该权限时会静默失败；
// 兼容模式追加未知 MIME（dummy/allowAndroidCamera）可退回通用选择器，不依赖相册权限。
const COMPAT_ACCEPT = 'image/*,dummy/allowAndroidCamera'
const COMPAT_KEY = 'flux.import.androidCompat'
const useDirPicker = typeof navigator.showDirectoryPicker === 'function'

const isStandalone =
  ['standalone', 'fullscreen', 'minimal-ui'].some(
    (mode) =>
      typeof window.matchMedia === 'function' &&
      window.matchMedia(`(display-mode: ${mode})`).matches,
  ) || window.navigator.standalone === true

const folderInput = ref(null)
const photoInput = ref(null)
const compatInput = ref(null)
const filesInput = ref(null)
const cameraInput = ref(null)
const videoInput = ref(null)
const pickerStuck = ref(false)
let pickerTimer = 0

// 记住 Android 上照片选择器是否曾经无响应，下次「选择图片」直接走兼容模式
function readCompatFlag() {
  try {
    return localStorage.getItem(COMPAT_KEY) === '1'
  } catch {
    return false
  }
}
function writeCompatFlag() {
  try {
    localStorage.setItem(COMPAT_KEY, '1')
  } catch {
    /* 隐私模式下忽略 */
  }
}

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

/** 所有输入框常驻 DOM（1px 隐藏而非 display:none），选中文件后统一处理并清空 value */
function onPickedInput(e) {
  clearPickerTimer()
  pickerStuck.value = false
  const input = e.target
  const files = Array.from(input.files || [])
  input.value = ''
  if (files.length) stageFiles(files)
}

// ---------- 自研导入面板：选择后先在页内预览、分类、勾选，再确认导入 ----------
const importType = ref('image') // image | video（视频仅界面预留）
const staged = ref([]) // [{ key, file, kind: 'image'|'video'|'other', url, selected }]
let stagedSeq = 0

const currentKind = computed(() => (importType.value === 'image' ? 'image' : 'video'))
const stagedCurrent = computed(() => staged.value.filter((x) => x.kind === currentKind.value))
const stagedSelected = computed(() => stagedCurrent.value.filter((x) => x.selected))
const stagedCounts = computed(() => ({
  image: staged.value.filter((x) => x.kind === 'image').length,
  video: staged.value.filter((x) => x.kind === 'video').length,
  other: staged.value.filter((x) => x.kind === 'other').length,
}))
const stagedAllSelected = computed(
  () => stagedCurrent.value.length > 0 && stagedCurrent.value.every((x) => x.selected),
)
const stagedEstimate = computed(() =>
  estimateImportBytes(stagedSelected.value.map((x) => x.file)),
)

function clearStaged() {
  for (const item of staged.value) {
    if (item.url) URL.revokeObjectURL(item.url)
  }
  staged.value = []
}

function stageFiles(files) {
  const list = Array.from(files || [])
  if (!list.length) return
  clearStaged()
  const { images, videos, others } = classifyPickedFiles(list)
  const build = (arr, kind) =>
    arr.map((file) => ({
      key: `${++stagedSeq}-${file.name}`,
      file,
      kind,
      url: kind === 'other' ? '' : URL.createObjectURL(file),
      selected: kind === currentKind.value,
    }))
  staged.value = [...build(images, 'image'), ...build(videos, 'video'), ...build(others, 'other')]
  show(`已选 ${staged.value.length} 项，可在下方${importType.value === 'image' ? '勾选后导入' : '预览'}`)
}

function onThumbError(item) {
  if (item.url) URL.revokeObjectURL(item.url)
  item.url = ''
}

function toggleStaged(key) {
  const item = staged.value.find((x) => x.key === key)
  if (item && item.kind === currentKind.value) item.selected = !item.selected
}

function toggleStagedAll() {
  const next = !stagedAllSelected.value
  for (const item of stagedCurrent.value) item.selected = next
}

function removeStaged(key) {
  const idx = staged.value.findIndex((x) => x.key === key)
  if (idx < 0) return
  const [item] = staged.value.splice(idx, 1)
  if (item.url) URL.revokeObjectURL(item.url)
}

function setImportType(type) {
  if (importType.value === type) return
  clearStaged()
  importType.value = type
}

function confirmStaged() {
  if (importType.value !== 'image') return
  const files = stagedSelected.value.map((x) => x.file)
  if (!files.length) return
  runImport(files, { fromStaged: true })
}

/**
 * 在用户手势的同步调用栈里直接点击常驻 input（避免动态创建/display:none 在部分 WebView 失效）：
 * - photos：accept="image/*"，Android 13+ 直达系统照片选择器（免相册权限）
 * - compat：accept="image/*,dummy/allowAndroidCamera"，退回通用选择器，不依赖相册权限
 * - files：不带 accept，走系统文件管理器
 * - camera：显式 capture，直接拍照
 * - video：预留视频入口，accept="video/*"
 */
function pickImages(mode = 'photos') {
  if (store.loading) return
  pickerStuck.value = false
  clearPickerTimer()
  let input = null
  let usingCompat = false
  if (mode === 'camera') input = cameraInput.value
  else if (mode === 'video') input = videoInput.value
  else if (mode === 'files') input = filesInput.value
  else if (mode === 'compat') {
    input = compatInput.value
    usingCompat = true
  } else if (isAndroid && readCompatFlag()) {
    input = compatInput.value
    usingCompat = true
  } else {
    input = photoInput.value
  }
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
      // 照片选择器静默失败：下次「选择图片」自动切到兼容模式
      if (isAndroid && mode === 'photos' && !usingCompat) writeCompatFlag()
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
const duplicateDialog = ref(null) // { files, hashes, duplicates, fromStaged }
let cancelRequested = false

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

async function runImport(files, options = {}) {
  const list = Array.from(files || [])
  if (!list.length || importing.value || duplicateDialog.value) return
  clearPickerTimer()
  pickerStuck.value = false
  importResult.value = null
  cancelRequested = false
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
    duplicateDialog.value = {
      files: list,
      hashes: scan.hashes,
      duplicates: scan.duplicates,
      fromStaged: !!options.fromStaged,
    }
    return
  }
  if (options.fromStaged) clearStaged()
  await executeImport(list, { hashes: scan.hashes, allowDuplicates: false })
}

async function executeImport(files, { hashes = [], allowDuplicates = false } = {}) {
  cancelRequested = false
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
  show('已取消导入')
}

function confirmDuplicateImport() {
  const pending = duplicateDialog.value
  if (!pending) return
  duplicateDialog.value = null
  if (pending.fromStaged) clearStaged()
  executeImport(pending.files, { hashes: pending.hashes, allowDuplicates: true })
}

function cancelImport() {
  cancelRequested = true
  show('正在停止导入…')
}

async function onDirectory(e) {
  const files = Array.from(e.target.files || [])
  e.target.value = ''
  if (files.length) await runImport(files)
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
  stageFiles(e.dataTransfer?.files)
}

function onDragLeave(e) {
  if (!e.currentTarget?.contains?.(e.relatedTarget)) dragging.value = false
}

function onPaste(e) {
  if (document.activeElement?.tagName === 'TEXTAREA' || document.activeElement?.tagName === 'INPUT') return
  const files = Array.from(e.clipboardData?.files || [])
  if (files.length) {
    e.preventDefault()
    stageFiles(files)
  }
}

// ---------- 筛选 ----------
const filter = ref('all') // all | favorite | candidate | trash
const counts = computed(() => ({
  all: store.images.length,
  favorite: store.images.filter((i) => i.isFavorite).length,
  candidate: store.images.filter((i) => i.captionStatus === 'candidate').length,
  trash: store.trash.length,
}))

const visibleImages = computed(() => {
  if (filter.value === 'trash') return store.trash
  let list = store.images
  if (filter.value === 'favorite') list = list.filter((i) => i.isFavorite)
  if (filter.value === 'candidate') list = list.filter((i) => i.captionStatus === 'candidate')
  return list
})

const {
  shown: displayedImages,
  hasMore: hasMoreImages,
  loadMore: loadMoreImages,
  reset: resetPaging,
} = useProgressiveList(visibleImages, { pageSize: 60 })
const moreBtn = ref(null)
useInfiniteSentinel(moreBtn, loadMoreImages)

function setFilter(next) {
  filter.value = next
  resetPaging()
  exitSelection()
  if (next === 'trash') store.loadTrash()
}

// ---------- 批量选择 ----------
const selecting = ref(false)
const selectedIds = ref([])
const selectedSet = computed(() => new Set(selectedIds.value))
const allSelected = computed(
  () => visibleImages.value.length > 0 && selectedIds.value.length === visibleImages.value.length,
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
  selectedIds.value = allSelected.value ? [] : visibleImages.value.map((i) => i.id)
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
  } catch (e) {
    show(e instanceof Error ? e.message : '批量删除失败')
  }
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

async function saveSource() {
  if (!active.value) return
  try {
    await store.updateSource(active.value.id, activeSource.value)
    active.value = findImage(active.value.id)
    show('来源已保存')
  } catch (e) {
    show(e instanceof Error ? e.message : '保存失败')
  }
}

async function saveCaption() {
  if (!active.value) return
  await store.confirmCaption(active.value.id, draft.value)
  active.value = findImage(active.value.id)
  show('配文已保存')
}

async function toggleFav() {
  if (!active.value) return
  try {
    await store.toggleFavorite(active.value.id)
    active.value = findImage(active.value.id)
  } catch (e) {
    show(e instanceof Error ? e.message : '操作失败')
  }
}

async function toggleTag(tagId) {
  if (!active.value) return
  const next = activeTags.value.includes(tagId)
    ? activeTags.value.filter((t) => t !== tagId)
    : [...activeTags.value, tagId]
  activeTags.value = next
  await store.setImageTags(active.value.id, next)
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
}

async function restore() {
  if (!active.value) return
  await store.restoreImage(active.value.id)
  active.value = null
  confirmAction.value = ''
  show('已恢复')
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
useCriticalTask('staging', () => staged.value.length > 0)
useCriticalTask('editing', () => !!active.value || showBatchTags.value || selecting.value)

onMounted(async () => {
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('paste', onPaste)
  window.addEventListener('keydown', onKeydown)
  try {
    await store.initialize()
  } catch {
    /* 初始化错误由 App 统一提示 */
  }
  await store.loadTrash()
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('paste', onPaste)
  window.removeEventListener('keydown', onKeydown)
  clearPickerTimer()
  clearStaged()
})
</script>

<template>
  <div
    class="page"
    @dragover.prevent="dragging = true"
    @dragleave="onDragLeave"
    @drop.prevent="onDrop"
  >
    <div class="page-head">
      <div>
        <h1>资源</h1>
        <div class="sub">共 {{ counts.all }} 张 · 待确认配文 {{ counts.candidate }} 张</div>
      </div>
      <div class="head-actions">
        <button
          v-if="filter !== 'trash' && store.images.length"
          class="btn sm"
          :class="selecting ? 'ghost' : 'outline'"
          @click="toggleSelectMode"
        >
          <AppIcon :name="selecting ? 'close' : 'check'" :size="15" />
          {{ selecting ? '退出' : '管理' }}
        </button>
      </div>
    </div>

    <!-- 导入区 -->
    <div class="card import-card" :class="{ dragging, busy: store.loading }">
      <div class="import-tabs" role="tablist">
        <button
          class="import-tab"
          :class="{ on: importType === 'image' }"
          @click="setImportType('image')"
        >
          <AppIcon name="imagePlus" :size="15" />
          图片
        </button>
        <button
          class="import-tab"
          :class="{ on: importType === 'video' }"
          @click="setImportType('video')"
        >
          <AppIcon name="play" :size="15" />
          视频 <span class="tab-badge">即将支持</span>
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
            <p>点击选择 · 拖拽到这里 · 桌面端支持 Ctrl+V 粘贴</p>
          </div>
          <button class="btn" :disabled="store.loading" @click.stop="pickImages('photos')">选择图片</button>
        </div>

        <div class="import-foot">
          <button v-if="!isMobile" class="link-btn" :disabled="store.loading" @click="pickFolder">
            <AppIcon name="folder" :size="15" />
            选择文件夹
          </button>
          <button
            v-else
            class="link-btn"
            :disabled="store.loading"
            @click="pickImages('files')"
          >
            <AppIcon name="folder" :size="15" />
            文件管理器选图
          </button>
          <span class="foot-note">图片只保存在本机浏览器，不会上传</span>
        </div>

        <!-- 移动端/PWA 备用选图路径：任一方式能弹出选择器即可 -->
        <div v-if="isMobile || isStandalone" class="import-alt">
          <span class="alt-label">弹不出选择器？</span>
          <button class="link-btn" :disabled="store.loading" @click="pickImages('compat')">兼容相册</button>
          <button class="link-btn" :disabled="store.loading" @click="pickImages('files')">文件管理器</button>
          <button class="link-btn" :disabled="store.loading" @click="pickImages('camera')">拍照</button>
          <a v-if="isAndroid && chromeOpenUrl" class="link-btn" :href="chromeOpenUrl">在 Chrome 中打开</a>
        </div>
      </template>

      <template v-else>
        <div
          class="import-main"
          role="button"
          tabindex="0"
          @click="pickImages('video')"
          @keydown.enter="pickImages('video')"
          @keydown.space.prevent="pickImages('video')"
        >
          <span class="import-icon"><AppIcon name="play" :size="26" /></span>
          <div class="import-text">
            <h3>导入视频</h3>
            <p>视频导入即将支持 · 可先选择视频预览，暂不写入图库</p>
          </div>
          <button class="btn" :disabled="store.loading" @click.stop="pickImages('video')">选择视频</button>
        </div>

        <div class="import-foot">
          <span class="foot-note">视频界面已预留，存储与播放将在后续版本开放</span>
        </div>
      </template>

      <input
        v-if="!useDirPicker && !isMobile"
        ref="folderInput"
        class="file-input"
        type="file"
        webkitdirectory
        directory
        multiple
        @change="onDirectory"
      />

      <!-- 常驻隐藏输入框：1px 隐藏而非 display:none，兼容对动态 input/display:none 静默失败的 PWA/WebView -->
      <input ref="photoInput" class="file-input" type="file" accept="image/*" multiple @change="onPickedInput" />
      <input ref="compatInput" class="file-input" type="file" :accept="COMPAT_ACCEPT" multiple @change="onPickedInput" />
      <input ref="filesInput" class="file-input" type="file" multiple @change="onPickedInput" />
      <input ref="cameraInput" class="file-input" type="file" accept="image/*" capture="environment" @change="onPickedInput" />
      <input ref="videoInput" class="file-input" type="file" accept="video/*" multiple @change="onPickedInput" />

      <!-- 自研导入面板：先预览、分类、勾选，再确认导入 -->
      <div v-if="staged.length" class="staging">
        <div class="spread st-head">
          <b>待导入（{{ staged.length }}）</b>
          <div class="row">
            <button class="link-btn" @click="toggleStagedAll">
              {{ stagedAllSelected ? '取消全选' : '全选' }}
            </button>
            <button class="link-btn" @click="clearStaged">清空</button>
          </div>
        </div>
        <div class="st-grid">
          <div
            v-for="item in staged"
            :key="item.key"
            class="st-cell"
            :class="{ off: !item.selected || item.kind === 'other' }"
            @click="toggleStaged(item.key)"
          >
            <img v-if="item.url" :src="item.url" :alt="item.file.name" class="st-thumb" @error="onThumbError(item)" />
            <div v-else class="st-thumb st-empty"><AppIcon name="info" :size="20" /></div>
            <span class="st-check" :class="{ on: item.selected }">
              <AppIcon v-if="item.selected" name="check" :size="12" />
            </span>
            <span v-if="item.kind === 'video'" class="st-kind">视频 · 即将支持</span>
            <span v-else-if="item.kind === 'other'" class="st-kind">不支持</span>
            <span class="st-name" :title="item.file.name">{{ item.file.name }}</span>
            <button class="st-remove" aria-label="移除" @click.stop="removeStaged(item.key)">
              <AppIcon name="close" :size="12" />
            </button>
          </div>
        </div>
        <div class="st-foot">
          <span class="muted small">
            图片 {{ stagedCounts.image }} · 视频 {{ stagedCounts.video }} · 不支持 {{ stagedCounts.other }}
            <template v-if="stagedEstimate"> · 预计占用约 {{ (stagedEstimate / 1024 / 1024).toFixed(1) }} MB</template>
          </span>
          <button
            v-if="importType === 'image'"
            class="btn sm"
            :disabled="!stagedSelected.length || store.loading || !!importing || !!duplicateDialog"
            @click="confirmStaged"
          >
            导入所选 {{ stagedSelected.length }} 张
          </button>
          <span v-else class="pill-disabled">视频导入即将支持</span>
        </div>
      </div>

      <!-- 导入进度 -->
      <div v-if="importing" class="import-progress">
        <div class="spread ip-head">
          <b>{{ importing.phase === 'check' ? `正在校验 ${importing.index} / ${importing.total}` : `正在导入 ${importing.index} / ${importing.total}` }}</b>
          <button v-if="!cancelRequested" class="link-btn" @click.stop="cancelImport">停止</button>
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
          <button class="link-btn" @click="importResult = null">关闭</button>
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
        点击后没有弹出选择窗口：<template v-if="isAndroid">已为你自动切换为「兼容选图」模式，请再点一次「选择图片」；也可以直接用下方按钮。</template>
        若仍无反应，请改用免权限方式或到 Chrome 打开本站：
        <span class="warn-actions">
          <button class="link-btn" :disabled="store.loading" @click="pickImages('compat')">
            兼容相册（推荐）
          </button>
          <button class="link-btn" :disabled="store.loading" @click="pickImages('files')">
            文件管理器选图（无需相册权限）
          </button>
          <button class="link-btn" :disabled="store.loading" @click="pickImages('camera')">
            拍照导入
          </button>
          <a v-if="isAndroid && chromeOpenUrl" class="link-btn" :href="chromeOpenUrl">
            在 Chrome 中打开
          </a>
        </span>
        如需开启相册权限：安装版权限由 Chrome 管理，请打开 Chrome → ⋮ → 设置 → 网站设置 → 照片和视频，
        允许本站点；若系统设置中存在「应用信息 → 权限」也可开启。数据只保存在当前浏览器内。
      </p>
    </div>

    <!-- 筛选 -->
    <div class="chips scroll filter-row">
      <button class="chip" :class="{ on: filter === 'all' }" @click="setFilter('all')">
        全部 {{ counts.all }}
      </button>
      <button class="chip" :class="{ on: filter === 'favorite' }" @click="setFilter('favorite')">
        收藏 {{ counts.favorite }}
      </button>
      <button class="chip" :class="{ on: filter === 'candidate' }" @click="setFilter('candidate')">
        待配文 {{ counts.candidate }}
      </button>
      <button class="chip" :class="{ on: filter === 'trash' }" @click="setFilter('trash')">
        回收站 {{ counts.trash }}
      </button>
    </div>

    <div v-if="displayedImages.length" class="media-grid">
      <div
        v-for="img in displayedImages"
        :key="img.id"
        class="media-cell"
        @click="onTileClick(img)"
      >
        <ImageTile
          :image="img"
          :selectable="selecting && filter !== 'trash'"
          :selected="selectedSet.has(img.id)"
        />
      </div>
    </div>
    <button
      v-if="hasMoreImages"
      ref="moreBtn"
      class="btn ghost sm block more-grid-btn"
      @click="loadMoreImages"
    >
      加载更多（已显示 {{ displayedImages.length }} / {{ visibleImages.length }}）
    </button>
    <div v-else-if="!visibleImages.length" class="empty-state">
      <span class="es-icon"><AppIcon name="image" :size="26" /></span>
      <h3>{{ filter === 'trash' ? '回收站是空的' : filter === 'all' ? '还没有图片' : '这里还没有内容' }}</h3>
      <p v-if="filter === 'all'">点击上方「选择图片」，把本地图片导入图库后开始刷图。</p>
      <p v-else-if="filter === 'trash'">删除的图片会先放进回收站，可随时恢复。</p>
      <p v-else>换个筛选条件看看，或先去导入一些图片。</p>
      <button v-if="filter === 'favorite' || filter === 'candidate'" class="btn ghost" @click="setFilter('all')">
        查看全部
      </button>
    </div>

    <!-- 批量操作栏 -->
    <Transition name="batchbar">
      <div v-if="selecting" class="batchbar">
        <div class="batch-left">
          <button class="batch-btn" @click="selectAll">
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
          <button class="batch-btn" :disabled="!selectedIds.length" @click="openBatchTags">
            <AppIcon name="tag" :size="18" />
            <span>标签</span>
          </button>
          <button class="batch-btn danger" :disabled="!selectedIds.length" @click="batchDelete">
            <AppIcon name="trash" :size="18" />
            <span>{{ confirmBatchDelete ? '确认删除' : '删除' }}</span>
          </button>
        </div>
      </div>
    </Transition>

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
            @click="toggleBatchTag(t.id)"
          >
            <span class="dot" :style="{ background: t.color }"></span>
            {{ t.name }}
          </button>
        </div>
        <div v-else class="empty-state" style="padding: 24px 0">
          <p>还没有标签，先去「标签」页创建。</p>
          <button class="btn ghost sm" @click="$router.push('/tags')">去创建</button>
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
            <button class="btn sm" @click="saveCaption">保存配文</button>
            <LikeHeart
              class="btn sm ghost"
              :active="!!active.isFavorite"
              :size="15"
              @toggle="toggleFav"
            >
              {{ active.isFavorite ? '已喜欢' : '喜欢' }}
            </LikeHeart>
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
                @click="toggleTag(t.id)"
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
              <button class="btn sm ghost" @click="saveSource">保存</button>
            </div>
          </div>

          <div v-if="confirmAction === 'trash'" class="confirm-bar">
            <span>确定删除？可在回收站恢复。</span>
            <div class="row">
              <button class="btn sm danger" @click="moveToTrash">确定删除</button>
              <button class="btn sm ghost" @click="confirmAction = ''">取消</button>
            </div>
          </div>
          <button v-else class="btn danger block" style="margin-top: 18px" @click="moveToTrash">
            <AppIcon name="trash" :size="16" />
            删除（移入回收站）
          </button>
        </template>

        <template v-else>
          <button class="btn block" @click="restore">
            <AppIcon name="refresh" :size="16" />
            恢复图片
          </button>
          <div v-if="confirmAction === 'purge'" class="confirm-bar">
            <span>彻底删除后不可恢复（含原图与缩略图）。</span>
            <div class="row">
              <button class="btn sm danger" @click="purge">确定彻底删除</button>
              <button class="btn sm ghost" @click="confirmAction = ''">取消</button>
            </div>
          </div>
          <button v-else class="btn danger block" style="margin-top: 8px" @click="purge">
            <AppIcon name="trash" :size="16" />
            彻底删除（不可恢复）
          </button>
        </template>
      </div>
    </div>

    <!-- 导入重复确认：仅在触发导入时出现，取消保留当前待导入列表 -->
    <ConfirmDialog
      :open="!!duplicateDialog"
      title="检测到重复图片"
      :message="duplicateMessage"
      cancel-text="取消导入"
      confirm-text="确认继续导入"
      @cancel="cancelDuplicateImport"
      @confirm="confirmDuplicateImport"
    />
  </div>
</template>

<style scoped>
.page { padding-bottom: calc(var(--content-bottom) + 76px); }
.more-grid-btn { margin-top: 10px; }
.source-row { display: flex; gap: 8px; }
.source-row input { flex: 1; min-width: 0; }
.source-row .btn { flex: none; }

/* 导入区 */
.import-card {
  position: relative;
  padding: 12px;
  transition: border-color 0.15s ease, background 0.15s ease;
  border-style: dashed;
  border-color: var(--line-strong);
}
.import-card.dragging {
  border-color: rgba(255, 45, 85, 0.65);
  background: rgba(255, 45, 85, 0.06);
}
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
.staging {
  margin-top: 10px;
  padding: 10px;
  border-radius: 12px;
  background: var(--surface-2);
  border: 1px solid var(--line);
}
.st-head { font-size: 12.5px; margin-bottom: 8px; }
.st-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(76px, 1fr));
  gap: 8px;
  max-height: 34vh;
  overflow-y: auto;
}
.st-cell {
  position: relative;
  border-radius: 10px;
  overflow: hidden;
  background: var(--surface-3);
  cursor: pointer;
  opacity: 1;
  transition: opacity 0.15s ease;
}
.st-cell.off { opacity: 0.45; }
.st-thumb {
  display: block;
  width: 100%;
  aspect-ratio: 1;
  object-fit: cover;
  background: #000;
}
.st-empty {
  display: grid;
  place-items: center;
  color: var(--text-3);
}
.st-check {
  position: absolute;
  top: 5px;
  left: 5px;
  width: 19px;
  height: 19px;
  display: grid;
  place-items: center;
  border-radius: 6px;
  border: 1.5px solid rgba(255, 255, 255, 0.8);
  background: rgba(0, 0, 0, 0.45);
  color: #fff;
}
.st-check.on {
  border-color: var(--accent);
  background: var(--accent);
}
.st-kind {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 18px;
  padding: 2px 4px;
  font-size: 9.5px;
  text-align: center;
  background: rgba(0, 0, 0, 0.72);
  color: #ffcf7a;
}
.st-name {
  display: block;
  padding: 3px 4px;
  font-size: 10px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.st-remove {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 19px;
  height: 19px;
  display: grid;
  place-items: center;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.6);
  color: #fff;
}
.st-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 9px;
  padding-top: 8px;
  border-top: 1px dashed var(--line);
}
.pill-disabled {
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
.import-text h3 { margin: 0 0 3px; font-size: 15.5px; }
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
.import-alt {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 14px;
  padding: 6px 6px 2px;
  border-top: 1px dashed var(--line);
  margin-top: 4px;
  font-size: 11.5px;
  color: var(--text-3);
}
.import-alt .link-btn { font-size: 11.5px; text-decoration: underline; }
.file-input { position: absolute; width: 1px; height: 1px; padding: 0; margin: 0; border: 0; opacity: 0; pointer-events: none; overflow: hidden; }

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

/* 筛选 */
.filter-row { margin: 2px 0 12px; }
.small { font-size: 12px; }

/* 批量栏 */
.batchbar {
  position: fixed;
  left: var(--bottom-inset);
  right: var(--bottom-inset);
  bottom: var(--content-bottom);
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
.dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
.tag-tip { margin: 10px 0 0; }

/* 窄屏：导入卡片整体可点，隐藏重复的主按钮，避免挤压文案 */
@media (max-width: 480px) {
  .import-main .btn { display: none; }
  .import-main { padding-right: 2px; }
}
</style>
