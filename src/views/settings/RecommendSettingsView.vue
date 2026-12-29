<script setup>
import { computed, onMounted, ref } from 'vue'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import { usePageBack } from '@/composables/usePageBack'
import { computeBrowseInsights } from '@/services/insights'
import {
  DEFAULTS,
  PARAM_DEFS,
  PARAM_UI_GROUPS,
  formatParamValue,
  getRecSettings,
  resetRecSettings,
  saveRecSetting,
} from '@/services/recommender'
import AppIcon from '@/components/AppIcon.vue'

const store = useAppStore()
const { show } = useToast()
const goBack = usePageBack('/settings')

const tab = ref('params') // params | metrics
const rec = ref({ ...DEFAULTS })
const showAdvancedRec = ref(false)
const insights = ref(null)
const insightsLoading = ref(false)

// 设置页滑块由推荐参数注册表（PARAM_DEFS / PARAM_UI_GROUPS）生成，新增参数无需改视图代码
const paramDefs = new Map(PARAM_DEFS.map((def) => [def.key, def]))
function toUiParam(key) {
  const def = paramDefs.get(key)
  return {
    key: def.key,
    label: def.label,
    min: def.min,
    max: def.max,
    step: def.step,
    format: (value) => formatParamValue(def, value),
    hint: def.hint,
  }
}
const recBasic = PARAM_UI_GROUPS.basic.map(toUiParam)
const recAdvanced = PARAM_UI_GROUPS.advanced.map(toUiParam)

const round = computed(() => {
  const m = store.roundMetrics
  const viewed = m.viewed || 0
  const skipped = m.skipped || 0
  const videoPlays = m.videoPlays || 0
  return {
    viewed,
    valid: m.valid || 0,
    skipped,
    avgDwell: m.dwellCount ? m.dwellSum / m.dwellCount : 0,
    fastSkipRate: viewed ? skipped / viewed : 0,
    sameTagRate: m.pairs ? m.sameTagPairs / m.pairs : 0,
    pairs: m.pairs || 0,
    videoPlays,
    videoCompleteRate: videoPlays ? (m.videoCompletes || 0) / videoPlays : 0,
    hasData: viewed > 0,
  }
})

function fmtDwell(ms) {
  if (!ms) return '—'
  const sec = ms / 1000
  if (sec >= 60) return `${Math.floor(sec / 60)} 分 ${Math.round(sec % 60)} 秒`
  return `${sec.toFixed(1)} 秒`
}

function pct(value) {
  return `${Math.round((value || 0) * 100)}%`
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

async function refresh() {
  try {
    await store.initialize()
  } catch {
    /* 初始化错误由 App 统一提示 */
  }
  try {
    rec.value = await getRecSettings()
  } catch {
    rec.value = { ...DEFAULTS }
  }
  loadInsights()
}

onMounted(refresh)
</script>

<template>
  <div class="page">
    <div class="page-head sub-head">
      <div class="head-left">
        <button class="back-btn" type="button" aria-label="返回" @click="goBack">
          <AppIcon name="arrowLeft" :size="18" />
        </button>
        <div>
          <h1>推荐设置</h1>
          <div class="sub">参数保存在本机 · 下一轮刷图生效</div>
        </div>
      </div>
    </div>

    <div class="seg settings-tabs" role="tablist" aria-label="推荐设置分类">
      <button
        type="button"
        role="tab"
        :aria-selected="tab === 'params'"
        :class="{ on: tab === 'params' }"
        @click="tab = 'params'"
      >
        参数调节
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="tab === 'metrics'"
        :class="{ on: tab === 'metrics' }"
        @click="tab = 'metrics'"
      >
        效果指标
      </button>
    </div>

    <div v-if="tab === 'params'" class="card">
      <div class="card-title">
        <AppIcon name="sliders" :size="18" />
        参数调节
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
      <button class="link-btn more-rec" type="button" @click="showAdvancedRec = !showAdvancedRec">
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
      <button class="btn ghost sm block" style="margin-top: 8px" type="button" @click="resetRec">
        恢复默认参数
      </button>
    </div>

    <div v-else class="card">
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
        <div><b>{{ round.viewed }}</b><span>已看项数</span></div>
        <div><b>{{ round.skipped }}</b><span>快速划过</span></div>
        <div v-if="round.videoPlays"><b>{{ pct(round.videoCompleteRate) }}</b><span>视频完播率</span></div>
        <div v-if="round.videoPlays"><b>{{ round.videoPlays }}</b><span>视频播放</span></div>
      </div>
      <p v-else class="muted small">还没有本轮浏览数据，去刷几张图后再回来看看。</p>

      <div class="insights-head">
        <span class="sheet-label">近 {{ insights?.days || 7 }} 天</span>
        <button class="link-btn" type="button" :disabled="insightsLoading" @click="loadInsights">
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
        <template v-if="insights.videoPlays">
          <div><b>{{ pct(insights.videoCompleteRate) }}</b><span>视频完播率</span></div>
          <div><b>{{ insights.videoPlays }}</b><span>视频播放</span></div>
          <div><b>{{ fmtDwell(insights.avgVideoPlayMs) }}</b><span>视频平均播放</span></div>
        </template>
      </div>
      <p v-else class="muted small">
        {{ insightsLoading ? '正在统计近期浏览…' : '最近 7 天还没有浏览记录。' }}
      </p>
      <p class="muted small">
        以单轮有效浏览、平均停留、快速划走与同类连续感为主，不以单纯点赞率为目标；调参后可对比这些指标。
      </p>
    </div>
  </div>
</template>

<style scoped>
.settings-tabs { display: flex; width: 100%; margin-bottom: 12px; padding: 4px; }
.settings-tabs button { flex: 1; justify-content: center; padding: 9px 12px; font-size: 13px; }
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
.insights-head { display: flex; align-items: center; justify-content: space-between; margin-top: 14px; }
.insights-head .sheet-label { margin-bottom: 8px; }
</style>
