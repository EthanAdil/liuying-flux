<script setup>
import { computed, onMounted, ref } from 'vue'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import { useCriticalTask } from '@/composables/useCriticalTask'
import { usePageBack } from '@/composables/usePageBack'
import { downloadBackup, restoreBackup } from '@/services/backup'
import { BACKUP_SCOPE_LIST, DEFAULT_BACKUP_SCOPE, resolveBackupScope } from '@/services/backupScope'
import { useVideoStore } from '@/video/stores/video'
import { formatBytes } from '@/video/media/videoMedia'
import AppIcon from '@/components/AppIcon.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'

const store = useAppStore()
const videoStore = useVideoStore()
const { show } = useToast()
const goBack = usePageBack('/settings')

const fileInput = ref(null)
const backupBusy = ref(false)
const backupProgress = ref('')
const exporting = ref(false)
const backupCancel = ref(false)
const confirmRestoreOpen = ref(false)
const pendingRestoreFile = ref(null)
// 导出范围由 BackupScope 策略表驱动：metadata 仅元数据 | images 元数据+图片 | all 元数据+图片+视频文件
const scope = ref(DEFAULT_BACKUP_SCOPE)
const SCOPES = BACKUP_SCOPE_LIST
const scopeDesc = computed(() => resolveBackupScope(scope.value).description)
// P3-04：压缩默认开启；口令短语留空则不加密（无找回服务，界面显式告知）
const compress = ref(true)
const passphrase = ref('')
const confirmPassphrase = ref('')
const restorePassphrase = ref('')

// 备份/恢复期间阻止自动刷新
useCriticalTask('restoring', () => backupBusy.value)

function phaseText(p) {
  if (!p) return ''
  if (p.phase === 'read') return `读取文件 ${p.current}/${p.total}：${p.name}`
  if (p.phase === 'restore') return `恢复文件 ${p.current}/${p.total}：${p.name}`
  if (p.phase === 'database') return '写入数据库…'
  if (p.phase === 'package') return '打包下载…'
  if (p.phase === 'encrypt') return '加密备份…'
  if (p.phase === 'decrypt') return '解密备份…'
  if (p.phase === 'done') return '已完成'
  return ''
}

async function doExport() {
  if (passphrase.value && passphrase.value !== confirmPassphrase.value) {
    show('两次输入的口令短语不一致')
    return
  }
  const resolved = resolveBackupScope(scope.value)
  const includeVideos = resolved.includeVideos
  backupBusy.value = true
  exporting.value = true
  backupCancel.value = false
  backupProgress.value = resolved.includeFiles
    ? includeVideos
      ? '准备导出（含视频文件）…'
      : '准备导出…'
    : '准备导出元数据…'
  try {
    const res = await downloadBackup({
      scope: scope.value,
      compress: compress.value,
      passphrase: passphrase.value,
      shouldCancel: () => backupCancel.value,
      onProgress: (p) => {
        backupProgress.value = phaseText(p)
      },
    })
    const mb = (res.size / 1024 / 1024).toFixed(2)
    const skipped = res.skipped?.length ? `，跳过 ${res.skipped.length} 个缺失文件` : ''
    const videoNote = includeVideos
      ? res.counts?.videoFiles
        ? `，含 ${res.counts.videoFiles} 个视频文件`
        : ''
      : res.counts?.videos
        ? `，含 ${res.counts.videos} 个视频元数据（不含视频文件）`
        : ''
    const protect = passphrase.value ? ' · 已加密' : ''
    show(`已导出 ${mb} MB${videoNote}${skipped}${protect}`)
  } catch (e) {
    if (e?.code === 'BACKUP_CANCELLED') show('已取消导出')
    else show(e instanceof Error ? e.message : '导出失败')
  } finally {
    passphrase.value = ''
    confirmPassphrase.value = ''
    backupBusy.value = false
    exporting.value = false
    backupProgress.value = ''
  }
}

function cancelExport() {
  backupCancel.value = true
}

function pickRestore() {
  if (backupBusy.value) return
  fileInput.value?.click()
}

function onRestore(e) {
  const file = e.target.files?.[0]
  e.target.value = ''
  if (!file) return
  pendingRestoreFile.value = file
  confirmRestoreOpen.value = true
}

function cancelRestore() {
  confirmRestoreOpen.value = false
  pendingRestoreFile.value = null
}

async function confirmRestore() {
  const file = pendingRestoreFile.value
  confirmRestoreOpen.value = false
  pendingRestoreFile.value = null
  if (!file) return
  backupBusy.value = true
  backupProgress.value = '准备恢复…'
  try {
    const r = await restoreBackup(file, {
      passphrase: restorePassphrase.value,
      onProgress: (p) => {
        backupProgress.value = phaseText(p)
      },
    })
    // 恢复后的统一重载：刷新图片/视频列表、重建索引、重置刷队并后台升级旧派生图
    await store.reloadAfterRestore()
    await videoStore.loadVideos().catch(() => undefined)
    const tip = r.metadataOnly ? '（仅元数据，不含文件）' : ''
    const videoTip = r.videos ? `、${r.videos} 个视频${r.videoFilesRestored ? `（含 ${r.videoFilesRestored} 个视频文件）` : ''}` : ''
    show(`已恢复 ${r.images} 张图片${videoTip}${tip}`)
  } catch (err) {
    if (err?.code === 'BACKUP_PASSPHRASE_REQUIRED') show('此备份已加密，请输入口令短语')
    else if (err?.code === 'BACKUP_PASSPHRASE_INVALID') show('口令短语错误，无法解密此备份')
    else show(err instanceof Error ? err.message : '恢复失败')
  } finally {
    restorePassphrase.value = ''
    backupBusy.value = false
    backupProgress.value = ''
  }
}

onMounted(async () => {
  try {
    await store.initialize()
  } catch {
    /* 初始化错误由 App 统一提示 */
  }
  try {
    await videoStore.initialize()
    await videoStore.loadVideos()
  } catch {
    /* 视频库不可用时仍可正常备份图片 */
  }
})
</script>

<template>
  <div class="page">
    <div class="page-head sub-head">
      <div class="head-left">
        <button class="back-btn" type="button" aria-label="返回" @click="goBack">
          <AppIcon name="arrowLeft" :size="18" />
        </button>
        <div>
          <h1>备份与恢复</h1>
          <div class="sub">数据只存于当前浏览器，建议定期导出</div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-title">
        <AppIcon name="download" :size="18" />
        导出与恢复
      </div>
      <p class="muted small">
        数据只存于当前浏览器，清理浏览器数据会丢失。导出为带版本标记的 <code>.fluxbackup</code> 二进制包（清单 + 原始文件，
        不转 base64），默认压缩并可选口令短语加密；默认备份包含元数据与图片，<b>不包含视频原文件</b>，可按需选择包含视频的完整范围。
        现行无加密备份与旧版 <code>.json</code> 备份仍可恢复。
      </p>
      <div class="sheet-label" style="margin-top: 12px">导出范围</div>
      <div class="chips backup-scope" role="group" aria-label="导出范围">
        <button
          v-for="s in SCOPES"
          :key="s.key"
          class="chip"
          :class="{ on: scope === s.key }"
          type="button"
          :disabled="backupBusy"
          @click="scope = s.key"
        >
          {{ s.label }}
        </button>
      </div>
      <p class="muted small scope-desc">{{ scopeDesc }}</p>
      <p v-if="scope === 'all' && videoStore.videos.length" class="warn-line">
        将包含 {{ videoStore.videos.length }} 个视频（约 {{ formatBytes(videoStore.totalBytes) }}），
        备份体积可能较大，导出期间请保持页面在前台并预留足够磁盘空间。
      </p>
      <div class="sheet-label" style="margin-top: 14px">加密与压缩</div>
      <label class="opt-line">
        <input v-model="compress" type="checkbox" :disabled="backupBusy" />
        <span>压缩备份以减小体积（默认开启）</span>
      </label>
      <div class="pass-grid">
        <input
          v-model="passphrase"
          type="password"
          autocomplete="new-password"
          placeholder="口令短语（留空则不加密）"
          :disabled="backupBusy"
        />
        <input
          v-model="confirmPassphrase"
          type="password"
          autocomplete="new-password"
          placeholder="再次输入口令短语"
          :disabled="backupBusy"
        />
      </div>
      <p class="warn-line">口令短语无法找回，忘记只能重新导出；请勿在公共设备留存口令。</p>
      <div class="row wrap" style="margin-top: 12px">
        <button class="btn" type="button" :disabled="backupBusy" @click="doExport">
          <AppIcon name="download" :size="16" />
          导出备份
        </button>
        <button class="btn ghost" type="button" :disabled="backupBusy" @click="pickRestore">
          <AppIcon name="upload" :size="16" />
          恢复备份
        </button>
        <button v-if="exporting" class="btn sm danger" type="button" @click="cancelExport">停止导出</button>
        <input
          ref="fileInput"
          type="file"
          accept=".fluxbackup,.json,application/octet-stream,application/json"
          hidden
          @change="onRestore"
        />
      </div>
      <p v-if="backupProgress" class="muted small" role="status" style="margin-top: 10px">
        {{ backupProgress }}
      </p>
      <input
        v-model="restorePassphrase"
        class="restore-pass"
        type="password"
        autocomplete="current-password"
        placeholder="恢复加密备份时需输入口令短语"
        :disabled="backupBusy"
        style="margin-top: 10px"
      />
      <p class="muted small" style="margin-top: 10px">
        恢复会先校验文件完整性（加密备份需先解密），再清空当前图库并整体替换；若备份包含视频则同时替换视频库。仅元数据备份不含文件，需本机已有对应文件。
      </p>
    </div>

    <ConfirmDialog
      :open="confirmRestoreOpen"
      title="恢复备份"
      message="恢复会清空并替换当前图库数据（图片、标签、事件与设置；若备份包含视频则同时替换视频库），确定继续？"
      confirm-text="确定恢复"
      danger
      @confirm="confirmRestore"
      @cancel="cancelRestore"
    />
  </div>
</template>

<style scoped>
.card-title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 15px;
  font-weight: 650;
  margin-bottom: 14px;
  color: var(--text);
}
.card-title .app-icon { color: var(--text-3); }
.small { font-size: 12px; }
.scope-desc { margin: 8px 0 0; line-height: 1.6; }
.warn-line {
  margin: 8px 0 0;
  padding: 8px 10px;
  border-radius: 10px;
  background: rgba(255, 176, 32, 0.1);
  border: 1px solid rgba(255, 176, 32, 0.32);
  color: #ffcf7a;
  font-size: 11.5px;
  line-height: 1.55;
}
.chip:disabled { opacity: 0.55; }
.opt-line {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  font-size: 12.5px;
  color: var(--text);
  cursor: pointer;
}
.opt-line input { accent-color: var(--accent); }
.pass-grid {
  display: grid;
  gap: 8px;
  margin-top: 10px;
}
.pass-grid input,
.restore-pass {
  width: 100%;
  height: 40px;
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid var(--glass-border);
  background: var(--glass);
  color: var(--text);
  font-size: 13px;
  outline: none;
}
.pass-grid input::placeholder,
.restore-pass::placeholder { color: var(--text-3); }
</style>
