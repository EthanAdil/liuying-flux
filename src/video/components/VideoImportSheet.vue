<script setup>
import { computed, ref } from 'vue'
import { useToast } from '@/composables/useToast'
import { useDialogFocus } from '@/composables/useDialogFocus'
import { useCriticalTask } from '@/composables/useCriticalTask'
import AppIcon from '@/components/AppIcon.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { MAX_VIDEO_BYTES, VIDEO_ACCEPT, VIDEO_FILE_ACCEPT } from '../constants'
import { formatBytes, isSupportedVideo } from '../media/videoMedia'
import { useVideoStore } from '../stores/video'
import VideoIcon from './VideoIcon.vue'

const props = defineProps({
  open: { type: Boolean, default: false },
})
const emit = defineEmits(['close'])

const store = useVideoStore()
const { show } = useToast()

const sheetRef = ref(null)
const primaryInput = ref(null)
const explicitInput = ref(null)
const dragging = ref(false)
const duplicateDialog = ref(null)

useDialogFocus(sheetRef, {
  active: () => props.open,
  onClose: () => emit('close'),
})
useCriticalTask(
  'video-importing',
  () => store.importing || !!duplicateDialog.value || store.loading,
)

const STAGE_LABELS = {
  check: '校验重复',
  hash: '校验内容',
  probe: '读取元数据与封面',
  write: '写入存储',
  meta: '整理元数据',
  done: '完成',
}
function stageLabel(stage) {
  return STAGE_LABELS[stage] || ''
}

const usagePct = computed(() => Math.min(100, Math.round(store.usageRatio * 100)))
const maxMb = Math.round(MAX_VIDEO_BYTES / 1024 / 1024)

const result = computed(() => store.importResult)
const showResult = computed(
  () =>
    !!result.value &&
    (result.value.failed || result.value.cancelled || result.value.quotaWarning || result.value.softLimitWarning),
)

function summary(r) {
  if (!r) return ''
  const parts = []
  if (r.cancelled) parts.push('已停止')
  if (r.imported) {
    parts.push(`导入 ${r.imported} 个视频${r.duplicateImported ? `（含重复导入 ${r.duplicateImported} 个）` : ''}`)
  }
  if (r.duplicated) parts.push(`跳过重复 ${r.duplicated} 个`)
  if (r.failed) parts.push(`失败 ${r.failed} 个`)
  if (r.quotaWarning) parts.push('存储余量可能不足')
  if (r.softLimitWarning) parts.push('视频总占用超过软上限')
  return parts.join(' · ') || '没有可导入的视频'
}

const duplicateMessage = computed(() => {
  const pending = duplicateDialog.value
  if (!pending) return ''
  const list = pending.duplicates
  const names = list.slice(0, 5).map((d) => d.name)
  const lines = []
  if (list.length === 1) {
    lines.push(`视频「${list[0].name}」已存在于视频库中，是否仍要继续导入？`)
  } else {
    lines.push(`以下 ${list.length} 个视频已存在于视频库中：`)
    for (const name of names) lines.push(`· ${name}`)
    if (list.length > names.length) lines.push(`…另有 ${list.length - names.length} 个`)
    lines.push('是否仍要继续导入？')
  }
  lines.push('确认继续后将复用同一份本地视频文件，并标注为「重复导入」。')
  return lines.join('\n')
})

/** 在用户手势中直接点击常驻 input，兼容 Android WebView / PWA 信任点击限制 */
function pick(mode = 'primary') {
  if (store.importing) return
  const input = mode === 'files' ? explicitInput.value : primaryInput.value
  if (!input) return
  input.value = ''
  try {
    input.click()
  } catch {
    show('无法打开文件选择器，请重试')
  }
}

function onPicked(e) {
  const input = e.target
  const files = Array.from(input.files || [])
  input.value = ''
  startFlow(files)
}

function onDrop(e) {
  dragging.value = false
  startFlow(e.dataTransfer?.files)
}

function onDragLeave(e) {
  if (!e.currentTarget?.contains?.(e.relatedTarget)) dragging.value = false
}

async function startFlow(files) {
  const list = Array.from(files || [])
  if (!list.length || store.importing || duplicateDialog.value) return
  const videos = list.filter((file) => isSupportedVideo(file))
  if (!videos.length) {
    show('仅支持 MP4 / WebM / MOV / OGG 等视频格式')
    return
  }
  if (videos.length < list.length) {
    show(`已忽略 ${list.length - videos.length} 个非视频文件`)
  }
  store.clearImportResult()
  let scan
  try {
    scan = await store.checkVideos(videos)
  } catch (e) {
    show('重复校验失败：' + (e instanceof Error ? e.message : '未知错误'))
    return
  }
  if (!scan) return
  if (scan.cancelled) {
    show('已取消导入')
    return
  }
  if (scan.duplicates.length) {
    duplicateDialog.value = {
      files: videos,
      hashes: scan.hashes,
      duplicates: scan.duplicates,
    }
    return
  }
  await executeImport(videos, { hashes: scan.hashes, allowDuplicates: false })
}

async function executeImport(files, { hashes = [], allowDuplicates = false } = {}) {
  try {
    const r = await store.importVideos(files, { hashes, allowDuplicates })
    if (!r) return
    show(summary(r))
  } catch (e) {
    show(e instanceof Error ? e.message : '导入失败')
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
  executeImport(pending.files, { hashes: pending.hashes, allowDuplicates: true })
}

function cancelImport() {
  if (!store.importing) return
  store.cancelImport()
  show('正在停止导入…')
}
</script>

<template>
  <div
    v-if="open"
    class="sheet-mask video-import-mask"
    @click.self="emit('close')"
    @dragover.prevent="dragging = true"
    @dragleave="onDragLeave"
    @drop.prevent="onDrop"
  >
    <div
      ref="sheetRef"
      class="sheet import-sheet video-import-sheet"
      role="dialog"
      aria-modal="true"
      aria-labelledby="video-import-title"
      tabindex="-1"
    >
      <div class="sheet-grabber"></div>
      <div class="sheet-head">
        <span id="video-import-title" class="sheet-title">导入视频</span>
        <button class="sheet-close" type="button" aria-label="关闭" @click="emit('close')">
          <AppIcon name="close" :size="16" />
        </button>
      </div>

      <div
        class="import-main"
        :class="{ dragging }"
        role="button"
        tabindex="0"
        @click="pick('primary')"
        @keydown.enter="pick('primary')"
        @keydown.space.prevent="pick('primary')"
      >
        <span class="import-icon"><VideoIcon name="videoPlus" :size="25" /></span>
        <div class="import-text">
          <h3>{{ store.importing ? '导入中…' : '导入视频' }}</h3>
          <p>
            点击选择本地视频，或将视频拖到这里（支持 MP4 / WebM / MOV / OGG，单文件不超过 {{ maxMb }} MB）
          </p>
        </div>
        <button class="btn" type="button" :disabled="store.importing" @click.stop="pick('primary')">
          选择视频
        </button>
      </div>

      <div class="import-foot">
        <button class="link-btn" type="button" :disabled="store.importing" @click="pick('files')">
          <AppIcon name="folder" :size="15" />
          按文件选择
        </button>
        <span class="foot-note">视频只保存在本机浏览器，不会上传</span>
      </div>

      <!-- 容量占用与软上限 -->
      <div class="cap-box">
        <div class="spread cap-head">
          <span>视频已占用 <b>{{ formatBytes(store.totalBytes) }}</b></span>
          <span class="muted-inline">软上限 {{ formatBytes(store.softLimitBytes) }} · {{ Math.round(store.usageRatio * 100) }}%</span>
        </div>
        <div class="cap-bar">
          <i :class="store.capacityLevel" :style="{ width: usagePct + '%' }"></i>
        </div>
        <p v-if="store.capacityLevel === 'over'" class="cap-warn">
          视频总占用已超过软上限，建议清理不需要的视频或在视频页调高上限。
        </p>
      </div>

      <!-- 导入进度（校验 / 导入共用 store 状态） -->
      <div v-if="store.importState" class="import-progress">
        <div class="spread ip-head">
          <b>
            {{ store.importState.phase === 'check'
              ? `正在校验 ${store.importState.index} / ${store.importState.total}`
              : `正在导入 ${store.importState.index} / ${store.importState.total}` }}
          </b>
          <button v-if="!store.importCancelling" class="link-btn" type="button" @click.stop="cancelImport">
            停止
          </button>
          <span v-else class="muted small">正在停止…</span>
        </div>
        <div class="ip-bar"><i :style="{ width: store.progressPct + '%' }"></i></div>
        <p class="ip-name">
          {{ store.importState.name }}
          <template v-if="store.importState.stage"> · {{ stageLabel(store.importState.stage) }}</template>
        </p>
        <p v-if="store.importState.phase === 'check'" class="ip-stats">
          正在比对视频内容哈希与已导入视频库…
        </p>
        <p v-else class="ip-stats">
          已导入 {{ store.importState.imported }} · 重复导入 {{ store.importState.duplicateImported || 0 }} · 跳过重复
          {{ store.importState.duplicated }} · 失败 {{ store.importState.failed }}
        </p>
      </div>

      <!-- 导入结果（异常 / 容量提醒时展开） -->
      <div v-if="showResult" class="import-result">
        <div class="spread">
          <b>{{ summary(result) }}</b>
          <button class="link-btn" type="button" @click="store.clearImportResult()">关闭</button>
        </div>
        <p v-if="result.quotaWarning" class="muted small">
          当前浏览器剩余空间可能不足以完成全部导入，建议先清理或调整视频上限。
        </p>
        <p v-if="result.softLimitWarning" class="muted small">
          导入后视频总占用超过软上限 {{ formatBytes(store.softLimitBytes) }}，可在视频页调整上限或删除不需要的视频。
        </p>
        <ul v-if="result.errors.length">
          <li v-for="err in result.errors.slice(0, 5)" :key="err">{{ err }}</li>
        </ul>
        <p v-if="result.errors.length > 5" class="muted small">
          另有 {{ result.errors.length - 5 }} 条未显示
        </p>
      </div>

      <p class="muted small import-tip">
        重复视频会先做内容哈希校验，弹窗确认后才继续导入并复用已有文件；导入过程中可关闭面板，视频页头「导入」按钮会继续显示进度。
      </p>
    </div>
  </div>

  <ConfirmDialog
    :open="!!duplicateDialog"
    title="检测到重复视频"
    :message="duplicateMessage"
    cancel-text="取消导入"
    confirm-text="确认继续导入"
    @cancel="cancelDuplicateImport"
    @confirm="confirmDuplicateImport"
  />

  <!-- 常驻隐藏输入框：1px 隐藏而非 display:none，用户手势内直接 click -->
  <input
    ref="primaryInput"
    class="video-file-input"
    type="file"
    :accept="VIDEO_ACCEPT"
    multiple
    @change="onPicked"
  />
  <input
    ref="explicitInput"
    class="video-file-input"
    type="file"
    :accept="VIDEO_FILE_ACCEPT"
    multiple
    @change="onPicked"
  />
</template>

<style scoped>
.video-import-sheet { padding-bottom: calc(18px + var(--safe-bottom)); }
.import-main {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 6px 10px;
  cursor: pointer;
  border-radius: 12px;
  border: 1px dashed transparent;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.import-main.dragging { background: var(--accent-soft); border-color: rgba(255, 45, 85, 0.5); }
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
.cap-box {
  margin-top: 10px;
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--surface-2);
  border: 1px solid var(--line);
}
.cap-head { font-size: 12px; color: var(--text-2); }
.cap-head b { color: var(--text); font-variant-numeric: tabular-nums; }
.muted-inline { font-size: 11.5px; color: var(--text-3); }
.cap-bar {
  height: 5px;
  border-radius: 999px;
  background: var(--surface-3);
  overflow: hidden;
  margin-top: 8px;
}
.cap-bar i {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--accent), var(--accent-2));
  transition: width 0.2s ease;
}
.cap-bar i.near { background: linear-gradient(90deg, #ffb020, #ff8a3d); }
.cap-bar i.over { background: linear-gradient(90deg, #ff4d6d, #ff2d55); }
.cap-warn { margin: 8px 0 0; font-size: 11.5px; line-height: 1.5; color: #ffcf7a; }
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
.ip-name {
  margin: 0 0 3px;
  font-size: 12px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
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
.small { font-size: 12px; }
.import-tip { margin: 12px 0 0; }
.video-file-input {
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
@media (max-width: 480px) {
  .import-main .btn { display: none; }
  .import-main { padding-right: 2px; }
}
</style>
