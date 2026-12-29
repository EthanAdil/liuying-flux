// 推荐参数元数据注册表：统一生成 DEFAULTS / BOUNDS、设置页滑块分组与展示格式。
// 新增推荐参数只需在此登记一次，避免默认值、钳制区间、设置页文案多处不同步。

export const PARAM_DEFS = [
  {
    key: 'epsilon',
    label: '探索率',
    group: 'basic',
    min: 0,
    max: 1,
    step: 0.05,
    default: 0.2,
    format: 'percent',
    hint: '越高越随机，越低越集中在高分图片',
  },
  {
    key: 'wFreshness',
    label: '新图权重',
    group: 'basic',
    min: 0,
    max: 2,
    step: 0.1,
    default: 0.4,
    format: 'fixed1',
    hint: '新导入图片加权',
  },
  {
    key: 'wRecent',
    label: '冷却权重',
    group: 'basic',
    min: 0,
    max: 2,
    step: 0.1,
    default: 0.8,
    format: 'fixed1',
    hint: '近期看过/看少的图片降权',
  },
  {
    key: 'recentBase',
    label: '刚看过的保底降权',
    group: 'basic',
    min: 0,
    max: 1,
    step: 0.05,
    default: 0.25,
    format: 'fixed2',
    hint: '24 小时内刚看过的图片只看一次也会降权',
  },
  {
    key: 'maxConsecutiveTag',
    label: '连续同标签上限',
    group: 'basic',
    min: 1,
    max: 10,
    step: 1,
    default: 3,
    format: 'count',
    suffix: '张',
    hint: '有替代候选时避免连续超过该数量',
  },
  {
    key: 'maxConsecutiveVideo',
    label: '连续视频上限',
    group: 'basic',
    min: 1,
    max: 10,
    step: 1,
    default: 2,
    format: 'count',
    suffix: '个',
    hint: '混合流中有替代候选时避免连续出现过多视频',
  },
  {
    key: 'halfLifeDays',
    label: '偏好半衰期',
    group: 'basic',
    min: 1,
    max: 30,
    step: 1,
    default: 7,
    format: 'count',
    suffix: '天',
    hint: '越久前的行为影响越小',
  },
  {
    key: 'wVideoComplete',
    label: '视频完播加成',
    group: 'basic',
    min: 0,
    max: 3,
    step: 0.1,
    default: 0.6,
    format: 'fixed1',
    hint: '完整看完视频时对共享标签画像的额外正向权重（0 关闭）',
  },
  {
    key: 'wColor',
    label: '主色相似权重',
    group: 'advanced',
    min: 0,
    max: 2,
    step: 0.05,
    default: 0.35,
    format: 'fixed2',
    hint: '与近期喜欢图片的主色接近程度',
  },
  {
    key: 'wCaption',
    label: '配文相似权重',
    group: 'advanced',
    min: 0,
    max: 2,
    step: 0.05,
    default: 0.25,
    format: 'fixed2',
    hint: '与近期喜欢图片的已确认配文相似度',
  },
  {
    key: 'wAffinity',
    label: '标签亲和度权重',
    group: 'advanced',
    min: 0,
    max: 2,
    step: 0.1,
    default: 1,
    format: 'fixed1',
    hint: '长期标签偏好权重',
  },
  {
    key: 'wContent',
    label: '近期喜欢标签权重',
    group: 'advanced',
    min: 0,
    max: 2,
    step: 0.1,
    default: 0.6,
    format: 'fixed1',
    hint: '与最近喜欢图片的标签相似度',
  },
  {
    key: 'maxConsecutiveTone',
    label: '连续同明暗上限',
    group: 'advanced',
    min: 2,
    max: 12,
    step: 1,
    default: 4,
    format: 'count',
    suffix: '张',
    hint: '避免长时间连续过暗/过亮',
  },
  {
    key: 'wVideoQuickSkip',
    label: '视频快划惩罚',
    group: 'advanced',
    min: 0,
    max: 2,
    step: 0.05,
    default: 0.3,
    format: 'fixed2',
    hint: '开头即划走的视频额外负向权重',
  },
  {
    key: 'wVideoEngagement',
    label: '视频偏好权重',
    group: 'advanced',
    min: 0,
    max: 2,
    step: 0.05,
    default: 0.5,
    format: 'fixed2',
    hint: '近期视频完播表现对视频候选分数的整体加成/降权',
  },
  {
    key: 'topK',
    label: '候选池大小',
    group: 'advanced',
    min: 1,
    max: 30,
    step: 1,
    default: 8,
    format: 'count',
    suffix: '张',
    hint: '利用分支参与 Softmax 抽样的候选数',
  },
  {
    key: 'temperature',
    label: '采样温度',
    group: 'advanced',
    min: 0.1,
    max: 2,
    step: 0.05,
    default: 0.5,
    format: 'fixed2',
    hint: '越高随机性越强',
  },
  {
    key: 'cooldownWindow',
    label: '冷却窗口',
    group: 'advanced',
    min: 1,
    max: 100,
    step: 1,
    default: 20,
    format: 'count',
    suffix: '次',
    hint: '浏览次数归一化窗口',
  },
]

export const PARAM_BY_KEY = new Map(PARAM_DEFS.map((def) => [def.key, def]))

export const PARAM_UI_GROUPS = {
  basic: PARAM_DEFS.filter((d) => d.group === 'basic').map((d) => d.key),
  advanced: PARAM_DEFS.filter((d) => d.group === 'advanced').map((d) => d.key),
}

export const DEFAULTS = Object.fromEntries(PARAM_DEFS.map((def) => [def.key, def.default]))
export const BOUNDS = Object.fromEntries(PARAM_DEFS.map((def) => [def.key, [def.min, def.max]]))

/** 设置页展示格式（由元数据 format 字段驱动） */
export function formatParamValue(def, value) {
  const v = Number(value)
  if (!Number.isFinite(v)) return '—'
  switch (def?.format) {
    case 'percent':
      return `${Math.round(v * 100)}%`
    case 'fixed1':
      return v.toFixed(1)
    case 'fixed2':
      return v.toFixed(2)
    case 'count':
      return `${Math.round(v)}${def.suffix || ''}`
    default:
      return String(v)
  }
}
