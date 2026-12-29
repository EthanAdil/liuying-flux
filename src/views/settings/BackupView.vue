<script setup>
import { onMounted, ref } from 'vue'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import { useCriticalTask } from '@/composables/useCriticalTask'
import { usePageBack } from '@/composables/usePageBack'
import { downloadBackup, restoreBackup } from '@/services/backup'
import AppIcon from '@/components/AppIcon.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'

const store = useAppStore()
const { show } = useToast()
const goBack = usePageBack('/settings')

const fileInput = ref(null)
const backupBusy = ref(false)
const backupProgress = ref('')
const exporting = ref(false)
const backupCancel = ref(false)
const confirmRestoreOpen = ref(false)
const pendingRestoreFile = ref(null)

// 备份/恢复期间阻止自动刷新
useCriticalTask('restoring', () => backupBusy.value)

function phaseText(p) {
  if (!p) return ''
  if (p.phase === 'read') return `读取文件 ${p.current}/${p.total}：${p.name}`
  if (p.phase === 'restore') return `恢复文件 ${p.current}/${p.total}：${p.name}`
  if (p.phase === 'database') return '写入数据库…'
  if (p.phase === 'package') return '打包下载…'
  if (p.phase === 'done') return '已完成'
  return ''
}

async function doExport(includeFiles = true) {
  backupBusy.value = true
  exporting.value = true
  backupCancel.value = false
  backupProgress.value = includeFiles ? '准备导出…' : '准备导出元数据…'
  try {
    const res = await downloadBackup({
      includeFiles,
      shouldCancel: () => backupCancel.value,
      onProgress: (p) => {
        backupProgress.value = phaseText(p)
      },
    })
    const mb = (res.size / 1024 / 1024).toFixed(2)
    const skipped = res.skipped?.length ? `，跳过 ${res.skipped.length} 个缺失文件` : ''
    show(`已导出 ${mb} MB${skipped}`)
  } catch (e) {
    if (e?.code === 'BACKUP_CANCELLED') show('已取消导出')
    else show(e instanceof Error ? e.message : '导出失败')
  } finally {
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
      onProgress: (p) => {
        backupProgress.value = phaseText(p)
      },
    })
    // 恢复后的统一重载：刷新列表、重建索引、重置刷队并后台升级旧派生图
    await store.reloadAfterRestore()
    const tip = r.metadataOnly ? '（仅元数据，不含图片文件）' : ''
    show(`已恢复 ${r.images} 张图片${tip}`)
  } catch (err) {
    show(err instanceof Error ? err.message : '恢复失败')
  } finally {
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
        数据只存于当前浏览器，清理浏览器数据会丢失。导出为 <code>.fluxbackup</code> 二进制包（清单 + 原始文件，
        不转 base64），包含全部图片与元数据；也可仅导出元数据。旧版 <code>.json</code> 备份仍可恢复。
      </p>
      <div class="row wrap" style="margin-top: 12px">
        <button class="btn" type="button" :disabled="backupBusy" @click="doExport(true)">
          <AppIcon name="download" :size="16" />
          导出备份（含图片）
        </button>
        <button class="btn ghost" type="button" :disabled="backupBusy" @click="doExport(false)">
          <AppIcon name="download" :size="16" />
          仅导出元数据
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
      <p class="muted small" style="margin-top: 10px">
        恢复会先校验文件完整性，再清空当前图库并整体替换；仅元数据备份不含图片文件，需本机已有对应文件。
      </p>
    </div>

    <ConfirmDialog
      :open="confirmRestoreOpen"
      title="恢复备份"
      message="恢复会清空并替换当前图库数据（图片、标签、事件与设置），确定继续？"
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
</style>
