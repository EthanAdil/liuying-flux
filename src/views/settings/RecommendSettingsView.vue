<script setup>
import { computed, onMounted, ref } from 'vue'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import { usePageBack } from '@/composables/usePageBack'
import { computeBrowseInsights } from '@/services/insights'
import {
  DEFAULTS,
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
        <div><b>{{ round.viewed }}</b><span>已看张数</span></div>
        <div><b>{{ round.skipped }}</b><span>快速划过</span></div>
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
