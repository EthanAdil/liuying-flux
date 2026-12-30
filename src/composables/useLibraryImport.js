// 图库导入流程 composable（S7 视图逻辑抽取）：重复校验、确认弹窗、导入进度与结果状态。

import { computed, ref } from 'vue'
import { checkImportDuplicates } from '@/services/importer'

const STAGE_LABELS = {
  check: '校验重复',
  hash: '校验内容',
  derive: '生成派生图',
  write: '写入存储',
  meta: '读取元数据',
  done: '完成',
}

export function summarizeImport(r) {
  if (!r) return ''
  const parts = []
  if (r.cancelled) parts.push('已停止')
  if (r.imported) {
    parts.push(
      `导入 ${r.imported} 张${r.duplicateImported ? `（含重复导入 ${r.duplicateImported} 张）` : ''}`,
    )
  }
  if (r.duplicated) parts.push(`跳过重复 ${r.duplicated} 张`)
  if (r.failed) parts.push(`失败 ${r.failed} 张`)
  if (r.quotaWarning) parts.push('存储余量可能不足')
  if (r.gifNotice) parts.push('动图仅保留首帧，以静态图展示与备份')
  return parts.join(' · ') || '没有可导入的图片'
}

export function buildDuplicateMessage(pending) {
  if (!pending) return ''
  const list = pending.duplicates || []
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
}

export function useLibraryImport({ store, show, hooks = {} } = {}) {
  const importing = ref(null) // { phase, index, total, name, imported, duplicated, duplicateImported, failed }
  const importResult = ref(null)
  const duplicateDialog = ref(null) // { files, hashes, duplicates }
  const showImport = ref(false)
  let cancelRequested = false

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

  function stageLabel(stage) {
    return STAGE_LABELS[stage] || ''
  }

  function summary(r) {
    return summarizeImport(r)
  }

  const duplicateMessage = computed(() => buildDuplicateMessage(duplicateDialog.value))

  async function runImport(files) {
    const list = Array.from(files || [])
    if (!list.length || importing.value || duplicateDialog.value) return
    hooks.onStart?.()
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
      hooks.onChanged?.()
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

  return {
    importing,
    importResult,
    duplicateDialog,
    showImport,
    progressPct,
    stageLabel,
    summary,
    duplicateMessage,
    openImport,
    runImport,
    executeImport,
    cancelDuplicateImport,
    confirmDuplicateImport,
    cancelImport,
  }
}
