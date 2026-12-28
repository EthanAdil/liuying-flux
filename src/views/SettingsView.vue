<script setup>
import { computed, onMounted, ref } from 'vue'
import { useAppStore } from '@/stores/app'
import { useUpdateStore } from '@/stores/update'
import { useToast } from '@/composables/useToast'
import { useCriticalTask } from '@/composables/useCriticalTask'
import { storageUsage } from '@/services/storage'
import { downloadBackup, restoreBackup } from '@/services/backup'
import { db, getDB } from '@/services/db'
import { rebuildIndex } from '@/services/search'
import { computeBrowseInsights } from '@/services/insights'
import {
  DEFAULTS,
  getRecSettings,
  resetRecSettings,
  saveRecSetting,
} from '@/services/recommender'
import { BUILD_SHORT } from '@/services/version'
import AppIcon from '@/components/AppIcon.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'

const store = useAppStore()
const updateStore = useUpdateStore()
const { show } = useToast()

const usage = ref({ usage: 0, quota: 0 })
const stats = ref({ images: 0, tags: 0, events: 0, candidates: 0, views: 0, favorites: 0, usedTags: 0 })
const tagDist = ref([])
const insights = ref(null)
const insightsLoading = ref(false)
const fileInput = ref(null)
const backupBusy = ref(false)
const backupProgress = ref('')
const exporting = ref(false)
const backupCancel = ref(false)
const confirmRepair = ref(false)
const confirmRestoreOpen = ref(false)
const pendingRestoreFile = ref(null)

const rec = ref({ ...DEFAULTS })
const showAdvancedRec = ref(false)
const recBasic = [
  { key: 'epsilon', label: '探索率', min: 0, max: 1, step: 0.05, format: (v) => `${Math.round(v * 100)}%`, hint: '越高越随机，越低越集中在高分图片' },
  { key: 'wFreshness', label: '新图权重', min: 0, max: 2, step: 0.1, format: (v) => v.toFixed(1), hint: '新导入图片加权' },
  { key: 'wRecent', label: '冷却权重', min: 0, max: 2, step: 0.1, format: (v) => v.toFixed(1), hint: '近期看过/看少的图片降权' },
  { key: 'recentBase', label: '刚看过的保底降权', min: 0, max: 1, step: 0.05, format: (v) => v.toFixed(2), hint: '24 小时内刚看过的图片只看一次也会降权' },
  { key: 'maxConsecutiveTag', label: '连续同标签上限', min: 1, max: 10, step: 1, format: (v) => `${v} 张`, hint: '有替代候选时避免连续超过该数量' },
  { key: 'halfLifeDays', label: '偏好半衰期', min: 1, max: 30, step: 1, format: (v) => `${v} 天`, hint: '越久前的行为影响越小' },
]
const recAdvanced = [
  { key: 'wColor', label: '主色相似权重', min: 0, max: 2, step: 0.05, format: (v) => v.toFixed(2), hint: '与近期喜欢图片的主色接近程度' },
  { key: 'wCaption', label: '配文相似权重', min: 0, max: 2, step: 0.05, format: (v) => v.toFixed(2), hint: '与近期喜欢图片的已确认配文相似度' },
  { key: 'wAffinity', label: '标签亲和度权重', min: 0, max: 2, step: 0.1, format: (v) => v.toFixed(1), hint: '长期标签偏好权重' },
  { key: 'wContent', label: '近期喜欢标签权重', min: 0, max: 2, step: 0.1, format: (v) => v.toFixed(1), hint: '与最近喜欢图片的标签相似度' },
  { key: 'maxConsecutiveTone', label: '连续同明暗上限', min: 2, max: 12, step: 1, format: (v) => `${v} 张`, hint: '避免长时间连续过暗/过亮' },
  { key: 'topK', label: '候选池大小', min: 1, max: 30, step: 1, format: (v) => `${v} 张`, hint: '利用分支参与 Softmax 抽样的候选数' },
  { key: 'temperature', label: '采样温度', min: 0.1, max: 2, step: 0.05, format: (v) => v.toFixed(2), hint: '越高随机性越强' },
  { key: 'cooldownWindow', label: '冷却窗口', min: 1, max: 100, step: 1, format: (v) => `${v} 次`, hint: '浏览次数归一化窗口' },
]

// 备份/恢复期间阻止自动刷新
useCriticalTask('restoring', () => backupBusy.value)

const updateStatusText = computed(() => {
  switch (updateStore.status) {
    case 'available': return '发现新版本'
    case 'scheduled': return `将在 ${updateStore.countdown} 秒后自动刷新`
    case 'critical': return '等待当前操作完成'
    case 'applying': return '正在刷新…'
    case 'failed': return updateStore.lastError || '上次更新未完成'
    case 'locked': return '今日自动刷新已暂停'
    default:
      if (updateStore.hasPending) return '已推迟刷新'
      return updateStore.locked ? '自动刷新已暂停' : '已是最新'
  }
})

const usagePct = computed(() => {
  if (!usage.value.quota) return 0
  return Math.min(100, Math.round((usage.value.usage / usage.value.quota) * 1000) / 10)
})

const persistText = computed(() => {
  switch (store.persistState) {
    case 'granted':
      return '已开启持久化存储，浏览器不会自动清理图库数据'
    case 'denied':
      return '未开启：存储空间紧张时，浏览器可能自动清理数据'
    case 'unsupported':
      return '当前浏览器不支持持久化存储申请'
    default:
      return '尚未申请，建议开启以保护本地图库'
  }
})

const round = computed(() => {
  const m = store.roundMetrics
  const viewed = m.viewed || 0
  const skipped = m.skipped || 0
  return {
    viewed,
    valid: m.valid || 0,
    skipped,
    avgDwell: m.dwellCount ? m.dwellSum / m.dwellCount : 0,
    fastSkipRate: viewed ? skipped / viewed : 0,
    sameTagRate: m.pairs ? m.sameTagPairs / m.pairs : 0,
    pairs: m.pairs || 0,
    hasData: viewed > 0,
  }
})

const topTagCount = computed(() => tagDist.value[0]?.count || 0)

function fmt(bytes) {
  if (!bytes) return '—'
  const mb = bytes / 1024 / 1024
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`
}

function fmtDwell(ms) {
  if (!ms) return '—'
  const sec = ms / 1000
  if (sec >= 60) return `${Math.floor(sec / 60)} 分 ${Math.round(sec % 60)} 秒`
  return `${sec.toFixed(1)} 秒`
}

function pct(value) {
  return `${Math.round((value || 0) * 100)}%`
}

function tagBarPct(tag) {
  if (!topTagCount.value) return 0
  return Math.max(4, Math.round((tag.count / topTagCount.value) * 100))
}

async function loadInsights() {
  insightsLoading.value = true
  try {
    insights.value = await computeBrowseInsights({ days: 7 })
  } catch {
    insights.value = null
  } finally {
    insightsLoading.value = false
  }
}

async function refresh() {
  usage.value = await storageUsage()
  const database = await getDB()
  const [eventCount, tags, imageTags] = await Promise.all([
    db.countEvents(),
    db.allTags(),
    database.getAll('imageTags'),
  ])
  const tagMap = new Map(tags.map((t) => [t.id, t]))
  const countMap = new Map()
  for (const rel of imageTags) {
    if (tagMap.has(rel.tagId)) countMap.set(rel.tagId, (countMap.get(rel.tagId) || 0) + 1)
  }
  const dist = [...countMap.entries()]
    .map(([id, count]) => ({ ...tagMap.get(id), count }))
    .sort((a, b) => b.count - a.count)
  tagDist.value = dist.slice(0, 8)
  stats.value = {
    images: store.images.length,
    tags: tags.length,
    events: eventCount,
    candidates: store.images.filter((i) => i.captionStatus === 'candidate').length,
    views: store.images.reduce((sum, img) => sum + (img.viewCount || 0), 0),
    favorites: store.images.filter((img) => img.isFavorite).length,
    usedTags: dist.length,
  }
  rec.value = await getRecSettings()
  await store.refreshPersistState()
  loadInsights()
}

async function onRecChange(key) {
  try {
    const safe = await saveRecSetting(key, rec.value[key])
    rec.value = { ...rec.value, [key]: safe }
    show('参数已保存，下一轮刷图 / 分段补货时生效')
  } catch (e) {
    show(e instanceof Error ? e.message : '保存参数失败')
  }
}

async function resetRec() {
  try {
    rec.value = await resetRecSettings()
    show('已恢复默认推荐参数')
  } catch (e) {
    show(e instanceof Error ? e.message : '恢复默认失败')
  }
}

async function requestPersist() {
  const state = await store.ensurePersistentStorage(true)
  await refresh()
  show(state === 'granted' ? '已开启持久化存储' : '浏览器暂未授予，可稍后再试')
}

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
    await store.loadImages()
    await store.loadTags()
    await rebuildIndex()
    await store.resetFeed()
    // 备份可能来自旧版派生资源，恢复后后台按原图升级缩略图
    store.upgradeLegacyAssets()
    await refresh()
    const tip = r.metadataOnly ? '（仅元数据，不含图片文件）' : ''
    show(`已恢复 ${r.images} 张图片${tip}`)
  } catch (err) {
    show(err instanceof Error ? err.message : '恢复失败')
  } finally {
    backupBusy.value = false
    backupProgress.value = ''
  }
}

async function checkUpdate() {
  await updateStore.checkNow()
}

function doRepair() {
  confirmRepair.value = false
  updateStore.repair()
}

onMounted(refresh)
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>设置</h1>
        <div class="sub">数据、推荐与存储</div>
      </div>
    </div>

    <div class="card">
      <div class="card-title">
        <AppIcon name="grid" :size="18" />
        数据概览
      </div>
      <div class="stats">
        <div><b>{{ stats.images }}</b><span>图片</span></div>
        <div><b>{{ stats.tags }}</b><span>标签</span></div>
        <div><b>{{ stats.candidates }}</b><span>待配文</span></div>
        <div><b>{{ stats.events }}</b><span>浏览事件</span></div>
      </div>
      <div class="stats stats-3">
        <div><b>{{ stats.views }}</b><span>浏览总次数</span></div>
        <div><b>{{ stats.favorites }}</b><span>喜欢</span></div>
        <div><b>{{ stats.usedTags }}</b><span>已用标签</span></div>
      </div>

      <div v-if="tagDist.length" class="tag-dist">
        <div class="usage-head">
          <span class="muted">标签分布（Top {{ tagDist.length }}）</span>
          <span class="muted">图片数</span>
        </div>
        <div v-for="t in tagDist" :key="t.id" class="dist-row">
          <span class="dist-name"><i :style="{ background: t.color }"></i>{{ t.name }}</span>
          <div class="dist-bar"><i :style="{ width: tagBarPct(t) + '%' }"></i></div>
          <span class="dist-count">{{ t.count }}</span>
        </div>
      </div>

      <div class="usage-head">
        <span class="muted">存储用量</span>
        <span class="muted">{{ fmt(usage.usage) }} / {{ fmt(usage.quota) }}</span>
      </div>
      <div class="usage-bar"><i :style="{ width: usagePct + '%' }"></i></div>
      <p class="muted small">图片与缩略图保存在本机浏览器的 OPFS，元数据保存在 IndexedDB，不会上传。</p>
    </div>

    <div class="card">
      <div class="card-title">
        <AppIcon name="sliders" :size="18" />
        推荐设置
      </div>
      <p class="muted small rec-tip">
        参数保存在本机，修改后在下一轮刷图或分段补货时生效；超出安全区间的值会自动钳制。
      </p>
      <div class="rec-grid">
        <div v-for="p in recBasic" :key="p.key" class="rec-item">
          <div class="rec-head">
            <span>{{ p.label }}</span>
            <b>{{ p.format(rec[p.key]) }}</b>
          </div>
          <input
            v-model.number="rec[p.key]"
            type="range"
            :min="p.min"
            :max="p.max"
            :step="p.step"
            :aria-label="p.label"
            @change="onRecChange(p.key)"
          />
          <p class="rec-hint">{{ p.hint }}</p>
        </div>
      </div>
      <button class="link-btn more-rec" @click="showAdvancedRec = !showAdvancedRec">
        <AppIcon name="chevronDown" :size="14" />
        {{ showAdvancedRec ? '收起更多参数' : '更多参数' }}
      </button>
      <div v-if="showAdvancedRec" class="rec-grid rec-advanced">
        <div v-for="p in recAdvanced" :key="p.key" class="rec-item">
          <div class="rec-head">
            <span>{{ p.label }}</span>
            <b>{{ p.format(rec[p.key]) }}</b>
          </div>
          <input
            v-model.number="rec[p.key]"
            type="range"
            :min="p.min"
            :max="p.max"
            :step="p.step"
            :aria-label="p.label"
            @change="onRecChange(p.key)"
          />
          <p class="rec-hint">{{ p.hint }}</p>
        </div>
      </div>
      <button class="btn ghost sm block" style="margin-top: 8px" @click="resetRec">恢复默认参数</button>
    </div>

    <div class="card">
      <div class="card-title">
        <AppIcon name="sparkles" :size="18" />
        推荐效果
      </div>
      <div class="sheet-label">本轮浏览</div>
      <div v-if="round.hasData" class="stats stats-3">
        <div><b>{{ round.valid }}</b><span>有效浏览</span></div>
        <div><b>{{ fmtDwell(round.avgDwell) }}</b><span>平均停留</span></div>
        <div><b>{{ pct(round.fastSkipRate) }}</b><span>快速划走</span></div>
        <div><b>{{ round.pairs ? pct(round.sameTagRate) : '—' }}</b><span>同类连续</span></div>
        <div><b>{{ round.viewed }}</b><span>已看张数</span></div>
        <div><b>{{ round.skipped }}</b><span>快速划过</span></div>
      </div>
      <p v-else class="muted small">还没有本轮浏览数据，去刷几张图后再回来看看。</p>

      <div class="insights-head">
        <span class="sheet-label">近 {{ insights?.days || 7 }} 天</span>
        <button class="link-btn" :disabled="insightsLoading" @click="loadInsights">
          {{ insightsLoading ? '计算中…' : '刷新指标' }}
        </button>
      </div>
      <div v-if="insights && insights.sampleSize" class="stats stats-3">
        <div><b>{{ insights.views }}</b><span>有效浏览</span></div>
        <div><b>{{ fmtDwell(insights.avgDwellMs) }}</b><span>平均停留</span></div>
        <div><b>{{ pct(insights.fastSkipRate) }}</b><span>快速划走</span></div>
        <div><b>{{ insights.pairs ? pct(insights.sameTagRate) : '—' }}</b><span>同类连续</span></div>
        <div><b>{{ insights.sampleSize }}</b><span>有效样本</span></div>
        <div><b>{{ insights.fastSkips }}</b><span>快划次数</span></div>
      </div>
      <p v-else class="muted small">
        {{ insightsLoading ? '正在统计近期浏览…' : '最近 7 天还没有浏览记录。' }}
      </p>
      <p class="muted small">
        以单轮有效浏览、平均停留、快速划走与同类连续感为主，不以单纯点赞率为目标；调参后可对比这些指标。
      </p>
    </div>

    <div class="card">
      <div class="card-title">
        <AppIcon name="info" :size="18" />
        存储保护
      </div>
      <div class="persist-row">
        <span class="status" :class="store.persistState">
          {{ store.persistState === 'granted' ? '已开启' : store.persistState === 'denied' ? '未开启' : store.persistState === 'unsupported' ? '不支持' : '未设置' }}
        </span>
        <span class="muted small">{{ persistText }}</span>
      </div>
      <button
        v-if="store.persistState !== 'granted' && store.persistState !== 'unsupported'"
        class="btn ghost block"
        style="margin-top: 12px"
        @click="requestPersist"
      >
        申请持久化存储
      </button>
      <p class="muted small">
        在 Chrome 中，授予持久化存储后，浏览器不会在磁盘紧张时自动清理本站数据；仍建议定期导出备份。
      </p>
    </div>

    <div class="card">
      <div class="card-title">
        <AppIcon name="refresh" :size="18" />
        应用更新
      </div>
      <div class="version-row">
        <span>当前版本</span>
        <b>v{{ updateStore.version }} · {{ BUILD_SHORT }}</b>
      </div>
      <div class="version-row">
        <span>更新状态</span>
        <span class="upd-status" :class="updateStore.status">{{ updateStatusText }}</span>
      </div>
      <div class="row wrap" style="margin-top: 12px">
        <button
          class="btn ghost"
          :disabled="updateStore.checking || updateStore.status === 'applying'"
          @click="checkUpdate"
        >
          <AppIcon name="refresh" :size="15" />
          {{ updateStore.checking ? '检查中…' : '检查更新' }}
        </button>
        <button class="btn outline" @click="confirmRepair = true">修复更新缓存</button>
      </div>
      <div v-if="confirmRepair" class="confirm-bar">
        <span>修复会重新下载应用外壳并清除旧缓存，不会删除图片、标签与设置。</span>
        <div class="row">
          <button class="btn sm danger" @click="doRepair">确定修复</button>
          <button class="btn sm ghost" @click="confirmRepair = false">取消</button>
        </div>
      </div>
      <p class="muted small">
        自动刷新在导入、配文/标签编辑、备份恢复期间会被暂停；连续刷新失败 3 次会暂停当日自动刷新。
      </p>
    </div>

    <div class="card">
      <div class="card-title">
        <AppIcon name="download" :size="18" />
        备份与恢复
      </div>
      <p class="muted small">
        数据只存于当前浏览器，清理浏览器数据会丢失。导出为 <code>.fluxbackup</code> 二进制包（清单 + 原始文件，
        不转 base64），包含全部图片与元数据；也可仅导出元数据。旧版 <code>.json</code> 备份仍可恢复。
      </p>
      <div class="row wrap" style="margin-top: 12px">
        <button class="btn" :disabled="backupBusy" @click="doExport(true)">
          <AppIcon name="download" :size="16" />
          导出备份（含图片）
        </button>
        <button class="btn ghost" :disabled="backupBusy" @click="doExport(false)">
          <AppIcon name="download" :size="16" />
          仅导出元数据
        </button>
        <button class="btn ghost" :disabled="backupBusy" @click="pickRestore">
          <AppIcon name="upload" :size="16" />
          恢复备份
        </button>
        <button v-if="exporting" class="btn sm danger" @click="cancelExport">停止导出</button>
        <input
          ref="fileInput"
          type="file"
          accept=".fluxbackup,.json,application/octet-stream,application/json"
          hidden
          @change="onRestore"
        />
      </div>
      <p v-if="backupProgress" class="muted small" role="status">{{ backupProgress }}</p>
      <p class="muted small">
        恢复会先校验文件完整性，再清空当前图库并整体替换；仅元数据备份不含图片文件，需本机已有对应文件。
      </p>
    </div>

    <div class="card about-card">
      <div class="about-logo">流影 Flux</div>
      <p class="muted small">
        个人自用的图片刷览系统，纯前端、零后端。推荐通过 Chrome 打开使用，可获得完整的导入与存储能力。
      </p>
      <p class="muted small">
        手机可将本站「添加到主屏幕」像 App 一样使用；若桌面版点击「选择图片」没有弹出选择器，
        请长按桌面图标 → 应用信息 → 权限，允许「照片和视频」后重试。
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
.stats {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
  margin-bottom: 12px;
}
.stats.stats-3 { grid-template-columns: repeat(3, 1fr); }
.stats div {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  padding: 10px 4px;
  border-radius: 12px;
  background: var(--surface-2);
  border: 1px solid var(--line);
}
.stats b { font-size: 17px; font-weight: 750; letter-spacing: 0.2px; text-align: center; }
.stats span { font-size: 11px; color: var(--text-3); }
.tag-dist { margin-bottom: 14px; }
.dist-row {
  display: grid;
  grid-template-columns: minmax(72px, 1.1fr) 1.4fr 34px;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
  font-size: 12px;
  color: var(--text-2);
}
.dist-name { display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dist-name i { width: 8px; height: 8px; border-radius: 50%; flex: none; }
.dist-bar { height: 5px; border-radius: 999px; background: var(--surface-3); overflow: hidden; }
.dist-bar i { display: block; height: 100%; border-radius: 999px; background: linear-gradient(90deg, var(--accent), var(--accent-2)); }
.dist-count { text-align: right; font-variant-numeric: tabular-nums; color: var(--text-3); }
.usage-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
.usage-bar {
  height: 6px;
  border-radius: 999px;
  background: var(--surface-3);
  overflow: hidden;
  margin-bottom: 10px;
}
.usage-bar i {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--accent), var(--accent-2));
  transition: width 0.3s ease;
}
.small { font-size: 12px; }
.rec-tip { margin: -4px 0 12px; }
.rec-grid { display: flex; flex-direction: column; gap: 12px; }
.rec-item { padding: 10px 11px; border-radius: 12px; background: var(--surface-2); border: 1px solid var(--line); }
.rec-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 12.5px; color: var(--text); }
.rec-head b { color: var(--accent-2); font-weight: 650; font-variant-numeric: tabular-nums; }
.rec-item input[type='range'] {
  width: 100%;
  margin: 8px 0 4px;
  padding: 0;
  border: none;
  background: transparent;
  box-shadow: none;
  accent-color: var(--accent);
}
.rec-hint { margin: 0; font-size: 11px; color: var(--text-3); line-height: 1.45; }
.more-rec { margin: 10px 0 2px; }
.rec-advanced { margin-top: 4px; }
.insights-head { display: flex; align-items: center; justify-content: space-between; margin-top: 14px; }
.insights-head .sheet-label { margin-bottom: 8px; }
.version-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 0;
  font-size: 12.5px;
  color: var(--text-2);
  border-bottom: 1px dashed var(--line);
}
.version-row b { color: var(--text); font-weight: 600; }
.upd-status { color: var(--text-2); }
.upd-status.available, .upd-status.scheduled, .upd-status.critical { color: var(--accent-2); }
.upd-status.failed, .upd-status.locked { color: var(--warn); }
.persist-row { display: flex; align-items: flex-start; gap: 10px; }
.status {
  flex: none;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  background: var(--surface-3);
  color: var(--text-2);
}
.status.granted { background: rgba(47, 214, 165, 0.14); color: var(--success); }
.status.denied { background: rgba(255, 176, 32, 0.12); color: var(--warn); }
.about-card { text-align: center; }
.about-logo {
  font-size: 20px;
  font-weight: 800;
  letter-spacing: 2px;
  margin-bottom: 10px;
  background: linear-gradient(120deg, #fff, #ff8fa3);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.about-card .muted { text-align: left; }
</style>
