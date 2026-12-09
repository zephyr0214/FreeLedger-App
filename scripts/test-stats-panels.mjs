/**
 * 统计页「组件管理」+ 恩格尔系数改手选的回归测试
 *
 *   node scripts/test-stats-panels.mjs
 *
 * 覆盖本轮用户需求：
 *   统计页右上方改成「组件管理」入口 → 新页面可排序 + 勾选显隐；
 *   恩格尔系数面板右侧可展开设置，用多选分类弹层让用户手选「算食品的支出分类」；
 *   **AI 识别食品分类的逻辑全部删除**，改成纯 storage。
 *
 * 检查项：
 *   1. utils/statsPanels.js：面板定义 key 齐全且唯一、默认顺序一致
 *   2. normalizeStatsPanels 容错（未知 key / 缺字段 / 脏数据 / 重复）
 *   3. moveStatPanel 越界不动、同分组内换位（隐藏项不占用户的视觉顺序）
 *   4. toggleStatPanel 勾选/取消
 *   5. visibleStatsPanels 顺序正确、hiddenStatsPanels 互补
 *   6. api/engel.js 不再引用 chat()，导出新的纯存储接口
 *   7. api/settings.js 有 statsPanels / engelFoodCategories 默认值，且做过对象合并
 *   8. pages.json 注册了 pages/settings/stats-panels
 *   9. pages/settings/stats-panels.vue 有勾选框 / 上下箭头 / 展开箭头 / 多选弹层
 *  10. components/CategoryMultiPickerSheet.vue 的 flat prop 默认 false（老调用方不变）
 *  11. pages/settings/category.vue 已彻底移除恩格尔相关调用
 */

import { readFileSync, existsSync } from 'fs'
import { join, dirname, resolve } from 'path'
import { fileURLToPath } from 'url'

import {
  STATS_PANEL_DEFS,
  DEFAULT_PANEL_ORDER,
  normalizeStatsPanels,
  visibleStatsPanels,
  hiddenStatsPanels,
  moveStatPanel,
  toggleStatPanel,
  isStatsPanelKey,
  getStatsPanelDef,
  chartModeOf,
  setPanelChart,
  panelDefaultsOf,
  setPanelDefaults,
  CHART_MODES,
  DEFAULT_CHART_MODE
} from '../utils/statsPanels.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

let pass = 0
let fail = 0

function check(name, actual, expected) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a === e) {
    pass++
  } else {
    fail++
    console.log(`FAIL  ${name}\n      实际 ${a}\n      期望 ${e}`)
  }
}

function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf-8')
}

/**
 * 只留代码、剥掉注释
 *
 * ★ 为什么要剥 ★
 *   api/engel.js 的头注释里**故意**写了「refreshEngelFoodCategories 等已删除」，
 *   讲清楚这轮删了什么、为什么删 —— 那是这个仓库的注释风格（解释设计与坑）。
 *   整文件搜索会把注释也当成命中，断言就必须改成「连注释都不许提」，
 *   等于逼着以后的人不敢写来历。所以断言一律针对剥掉注释后的代码。
 */
function codeOf(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

/* ==================================== 1. 面板定义 */

console.log('=== 1. 面板定义：key 齐全且唯一 ===')

const KEYS = STATS_PANEL_DEFS.map((d) => d.key)
/*
 * ★ 面板清单会随需求增长，不写死数量 ★
 *   原来这里钉的是 7 个（第一版统计页的 7 块），
 *   本轮加了环比 / 储蓄率 / 预算执行三块，写死的断言就全废了。
 *   真正要守的是「定义顺序 = 默认渲染顺序」「key 唯一」「每个都有 name/desc」，
 *   数量本身没有意义 —— 改成一个下限断言，防止误删。
 */
const EXPECTED_KEYS = [
  'category', 'account', 'trend', 'heatmap', 'comparison', 'mom', 'engel',
  'savings', 'budget', 'average', 'top'
]

check('面板数量与预期清单一致', STATS_PANEL_DEFS.length, EXPECTED_KEYS.length)

/*
 * ★ 期望值从 EXPECTED_KEYS 推导，不手抄整串 ★
 *   面板清单会增长（本轮从 7 加到 10），手抄的整串每加一块就要改一遍。
 *   这里只断言「用户排的两个在前、其余按默认顺序补齐、总数不变」。
 */
const trailingExpected = ['top', 'category']
  .concat(EXPECTED_KEYS.filter((k) => k !== 'top' && k !== 'category'))
check('key 顺序与统计页渲染顺序一致', KEYS, EXPECTED_KEYS)
check('key 无重复', new Set(KEYS).size, KEYS.length)
check('DEFAULT_PANEL_ORDER 与定义一致', DEFAULT_PANEL_ORDER, KEYS)
check('每个面板都有 name', STATS_PANEL_DEFS.every((d) => !!d.name), true)
check('每个面板都有 desc', STATS_PANEL_DEFS.every((d) => !!d.desc), true)
check('可编辑面板：分类 / 账户 / 同比 / 环比 / 恩格尔 / 平均',
  STATS_PANEL_DEFS.filter((d) => d.editable).map((d) => d.key),
  ['category', 'account', 'comparison', 'mom', 'engel', 'average'])
check('图表可配置面板：分类 / 账户', STATS_PANEL_DEFS.filter((d) => d.chart).map((d) => d.key), ['category', 'account'])
check('默认维度可配置的面板',
  STATS_PANEL_DEFS.filter((d) => Array.isArray(d.defaults)).map((d) => d.key),
  ['category', 'account', 'comparison', 'mom', 'average'])
check('isStatsPanelKey 认合法 key', isStatsPanelKey('engel'), true)
check('isStatsPanelKey 拒未知 key', isStatsPanelKey('nope'), false)
check('isStatsPanelKey 拒空值', isStatsPanelKey(null), false)
check('getStatsPanelDef 取到定义', getStatsPanelDef('top').name, '最高的 10 笔消费')
check('getStatsPanelDef 未知 key 返回 null', getStatsPanelDef('nope'), null)

/* ==================================== 2. normalize 容错 */

console.log('\n=== 2. normalizeStatsPanels 容错 ===')

check('null → 默认全量顺序', normalizeStatsPanels(null).order, EXPECTED_KEYS)
check('null → 没有隐藏项', normalizeStatsPanels(null).hidden, [])

const dirty = normalizeStatsPanels({
  order: ['top', 'unknown_key', 'top', '', null, 42, 'category'],
  hidden: ['engel', 'engel', 'bogus', null]
})
check('剔除未知 key / 非字符串', dirty.order, trailingExpected)
check('hidden 只保留合法 key 且去重', dirty.hidden, ['engel'])

check('raw 是数组 → 走默认值', normalizeStatsPanels([]).order, EXPECTED_KEYS)
check('raw 是字符串 → 走默认值', normalizeStatsPanels('oops').order, EXPECTED_KEYS)
check('缺 order 字段 → 补齐默认', normalizeStatsPanels({ hidden: [] }).order, EXPECTED_KEYS)
check('缺 hidden 字段 → 空数组', normalizeStatsPanels({ order: [] }).hidden, [])
check('order 为空数组 → 补齐默认顺序', normalizeStatsPanels({ order: [] }).order, EXPECTED_KEYS)

// 用户只排了 3 个：剩下的按默认顺序追加在尾部，不能插回中间打乱用户排好的结果
check(
  '缺的 key 追加在尾部（不打乱用户排序）',
  normalizeStatsPanels({ order: ['top', 'category'] }).order,
  trailingExpected
)

// 不能修改入参
const rawInput = { order: ['top'], hidden: ['engel'] }
const rawSnapshot = JSON.stringify(rawInput)
normalizeStatsPanels(rawInput)
check('不修改入参', JSON.stringify(rawInput), rawSnapshot)

/* ==================================== 3. moveStatPanel */

console.log('\n=== 3. moveStatPanel：上移/下移 ===')

check(
  '中间项上移一格',
  moveStatPanel(null, 'account', -1).order.slice(0, 2),
  ['account', 'category']
)
check(
  '中间项下移一格',
  moveStatPanel(null, 'account', 1).order.slice(1, 3),
  ['trend', 'account']
)
check('首项上移不动', moveStatPanel(null, 'category', -1).order, EXPECTED_KEYS)
check('末项下移不动', moveStatPanel(null, 'top', 1).order, EXPECTED_KEYS)
check('未知 key 不动', moveStatPanel(null, 'nope', -1).order, EXPECTED_KEYS)
check('delta=0 不动', moveStatPanel(null, 'trend', 0).order, EXPECTED_KEYS)
check('移动不影响 hidden', moveStatPanel({ order: [], hidden: ['top'] }, 'average', 1).hidden, ['top'])

/*
 * 隐藏项占着 order 里的位置，但用户在「已显示」列表里看的是连续的一项。
 * 上移必须跳过隐藏项，否则点了箭头「什么都不发生」。
 */
const withHidden = { order: [...EXPECTED_KEYS], hidden: ['trend'] }
// 已显示序列是 category, account, heatmap, comparison, engel, ...
// 对 comparison 点 ↑：跨过隐藏的 trend，和 heatmap 换位
check(
  '上移跳过隐藏项',
  moveStatPanel(withHidden, 'comparison', -1).order.slice(0, 4),
  ['category', 'account', 'trend', 'comparison']
)
check(
  '下移跳过隐藏项',
  moveStatPanel(withHidden, 'account', 1).order.slice(0, 4),
  ['category', 'trend', 'heatmap', 'account']
)

/*
 * 隐藏项自己也能在「未显示」分组外被移动时保持隔离：
 * 未显示列表里没有箭头，但函数层面不能把隐藏项和可见项互换（会造成视觉错位）。
 */
const singleHidden = { order: [...EXPECTED_KEYS], hidden: ['top'] }
check(
  '隐藏项的上移只和其它隐藏项换位（只有一个隐藏项 → 不动）',
  moveStatPanel(singleHidden, 'top', -1).order,
  EXPECTED_KEYS
)

/* ==================================== 4. toggleStatPanel */

console.log('\n=== 4. toggleStatPanel：显隐 ===')

check('取消勾选 → 进 hidden', toggleStatPanel(null, 'engel', false).hidden, ['engel'])
check(
  '取消勾选后 order 不变（位置留着）',
  toggleStatPanel(null, 'engel', false).order,
  EXPECTED_KEYS
)
check('重新勾选 → 从 hidden 移除', toggleStatPanel({ order: [], hidden: ['engel'] }, 'engel', true).hidden, [])
check('重复取消不产生重复项', toggleStatPanel({ order: [], hidden: ['engel'] }, 'engel', false).hidden, ['engel'])
check('隐藏与顺序互不影响', toggleStatPanel({ order: [], hidden: ['engel'] }, 'top', false).hidden, ['engel', 'top'])
check('未知 key 勾选无效', toggleStatPanel(null, 'nope', false).hidden, [])

/* ==================================== 4b. 图表样式配置 */

console.log('\n=== 4b. 图表样式：环形图 / 矩形树图 ===')

check('默认两种图表都是环形图', normalizeStatsPanels(null).charts, { category: 'donut', account: 'donut' })
check('脏模式回落环形图', normalizeStatsPanels({ charts: { category: 'pie', account: 'treemap' } }).charts, { category: 'donut', account: 'treemap' })
check('charts 不是对象 → 默认', normalizeStatsPanels({ charts: [] }).charts, { category: 'donut', account: 'donut' })
check('chartModeOf 读分类', chartModeOf({ charts: { category: 'treemap' } }, 'category'), 'treemap')
check('chartModeOf 未知面板 → 默认', chartModeOf(null, 'trend'), DEFAULT_CHART_MODE)
check('CHART_MODES 只有两种', CHART_MODES, ['donut', 'treemap'])

{
  const next = setPanelChart({ order: ['top', 'category'], hidden: ['engel'] }, 'category', 'treemap')
  check('setPanelChart 改分类', next.charts.category, 'treemap')
  check('setPanelChart 不动账户', next.charts.account, 'donut')
  check('setPanelChart 保留顺序', next.order, trailingExpected)
  check('setPanelChart 保留隐藏项', next.hidden, ['engel'])
  check('setPanelChart 未知面板无效', setPanelChart(null, 'trend', 'treemap').charts.category, 'donut')
  check('setPanelChart 非法模式无效', setPanelChart(null, 'category', 'pie').charts.category, 'donut')
}

/* ==================================== 4c. 默认显示配置 */

console.log('\n=== 4c. 默认显示：一级/二级、账户/类别、支出/收入 ===')

check('默认值出厂配置', normalizeStatsPanels(null).defaults, {
  category: { level: 'root', type: 'expense' },
  account: { view: 'account', type: 'expense' },
  comparison: { level: 'root', type: 'expense' },
  mom: { level: 'root', type: 'expense' },
  average: { level: 'root', type: 'expense' }
})
check('脏值回落出厂默认', normalizeStatsPanels({
  defaults: {
    category: { level: 'sub', type: 'bogus' },
    account: { view: 'type', type: 'income' }
  }
}).defaults, {
  category: { level: 'sub', type: 'expense' },
  account: { view: 'type', type: 'income' },
  comparison: { level: 'root', type: 'expense' },
  mom: { level: 'root', type: 'expense' },
  average: { level: 'root', type: 'expense' }
})
check('panelDefaultsOf 读分类', panelDefaultsOf({ defaults: { category: { level: 'sub' } } }, 'category').level, 'sub')
check('panelDefaultsOf 未知面板 → null', panelDefaultsOf(null, 'trend'), null)

{
  const next = setPanelDefaults({ order: ['top', 'category'], hidden: ['engel'] }, 'category', { level: 'sub', type: 'income' })
  check('setPanelDefaults 改层级', next.defaults.category.level, 'sub')
  check('setPanelDefaults 改收支', next.defaults.category.type, 'income')
  check('setPanelDefaults 保留顺序', next.order, trailingExpected)
  check('setPanelDefaults 保留隐藏项', next.hidden, ['engel'])
  check('setPanelDefaults 不动其它面板', next.defaults.account.view, 'account')
  check('setPanelDefaults 未知面板无效', setPanelDefaults(null, 'trend', { level: 'sub' }).defaults.category.level, 'root')
  check('setPanelDefaults 非法值无效', setPanelDefaults(null, 'category', { level: 'nope' }).defaults.category.level, 'root')
}

/* ==================================== 5. visibleStatsPanels */

console.log('\n=== 5. visibleStatsPanels / hiddenStatsPanels ===')

check('默认全显示', visibleStatsPanels(null).map((p) => p.key), EXPECTED_KEYS)
check(
  '隐藏一个后少一个',
  visibleStatsPanels({ order: [], hidden: ['trend'] }).map((p) => p.key),
  EXPECTED_KEYS.filter((k) => k !== 'trend')
)
check(
  '按用户排的顺序返回',
  visibleStatsPanels({ order: ['top', 'category'], hidden: [] }).map((p) => p.key),
  trailingExpected
)
check(
  '返回的是带 key 的 def（统计页 panelVisible 依赖）',
  visibleStatsPanels({ order: ['top'], hidden: [] })[0],
  { key: 'top', name: '最高的 10 笔消费', desc: '这段时间最大的几笔', editable: false }
)
check('hiddenStatsPanels 与可见项互补', hiddenStatsPanels({ order: [], hidden: ['engel'] }).map((p) => p.key), ['engel'])
check(
  '可见 + 隐藏 = 全量面板',
  visibleStatsPanels({ order: [], hidden: ['engel'] }).length +
    hiddenStatsPanels({ order: [], hidden: ['engel'] }).length,
  STATS_PANEL_DEFS.length
)

/* ==================================== 6. api/engel.js 纯存储 */

console.log('\n=== 6. api/engel.js：AI 判定逻辑已删除 ===')

const ENGEL = codeOf(read('api/engel.js'))
const ENGEL_RAW = read('api/engel.js')

check('不再引用 chat(', /chat\s*\(/.test(ENGEL), false)
check('不再有 AI 判定入口 ensureEngelFoodCategories', /ensureEngelFoodCategories/.test(ENGEL), false)
check('不再有 refreshEngelFoodCategories', /refreshEngelFoodCategories/.test(ENGEL), false)
check('不再有 getEngelCacheState', /getEngelCacheState/.test(ENGEL), false)
check('不再有 getCachedEngelFoodIds', /getCachedEngelFoodIds/.test(ENGEL), false)
check('不再 import ai.js', /from\s+['"][^'"]*\/ai\.js['"]/.test(ENGEL), false)
check('保留 ENGEL_FOOD_KEY 导出', /export const ENGEL_FOOD_KEY = 'engelFoodCategories'/.test(ENGEL), true)
check('导出 getEngelFoodIds', /export async function getEngelFoodIds\s*\(/.test(ENGEL), true)
check('导出 setEngelFoodIds', /export async function setEngelFoodIds\s*\(/.test(ENGEL), true)
check('导出 clearEngelFoodIds', /export async function clearEngelFoodIds\s*\(/.test(ENGEL), true)
check('注释里说明了为什么改成手选', /AI 判定/.test(ENGEL_RAW), true)

/* ==================================== 7. api/settings.js */

console.log('\n=== 7. api/settings.js：新增默认设置项 ===')

const SETTINGS = read('api/settings.js')

check('DEFAULT_SETTINGS 有 statsPanels', /statsPanels:\s*\{\s*order:\s*\[\],\s*hidden:\s*\[\]\s*\}/.test(SETTINGS), true)
check('DEFAULT_SETTINGS 有 engelFoodCategories', /engelFoodCategories:\s*\[\]/.test(SETTINGS), true)
check(
  'getAllSettings 对 statsPanels 做对象展开合并',
  /out\.statsPanels\s*=\s*mergeObjectSetting\(/.test(SETTINGS),
  true
)
check('没有把 statsPanels 直接赋值覆盖默认值', /out\.statsPanels\s*=\s*JSON\.parse/.test(SETTINGS), false)

/* ==================================== 8. pages.json 路由 */

console.log('\n=== 8. pages.json：注册组件管理页 ===')

const rawPages = read('pages.json')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
const pagesJson = JSON.parse(rawPages)
const route = pagesJson.pages.find((p) => p.path === 'pages/settings/stats-panels')

check('路由已注册', !!route, true)
check('navigationStyle 是 custom', route && route.style.navigationStyle, 'custom')
check('navigationBarTitleText 是「组件管理」', route && route.style.navigationBarTitleText, '组件管理')
check('页面文件存在', existsSync(join(ROOT, 'pages/settings/stats-panels.vue')), true)

/* ==================================== 9. 组件管理页形态 */

console.log('\n=== 9. pages/settings/stats-panels.vue：勾选框 + 箭头 + 设置区 ===')

const PANEL_PAGE_RAW = read('pages/settings/stats-panels.vue')
const panelTemplate = (PANEL_PAGE_RAW.match(/<template>([\s\S]*)<\/template>/) || [])[1] || ''
const panelStyle = (PANEL_PAGE_RAW.match(/<style[^>]*>([\s\S]*)<\/style>/) || [])[1] || ''

check('用 PageNav 且标题「组件管理」', /<PageNav title="组件管理"/.test(panelTemplate), true)
check('有自绘勾选框', /class="panel-box/.test(panelTemplate), true)
check('勾选框里有 ✓', /class="panel-tick">✓/.test(panelTemplate), true)
check('勾选框选中态用主题色实底', /\.panel-box\.on\s*\{[\s\S]{0,160}?background-color:\s*var\(--app-primary\)/.test(panelStyle), true)
check('有上移箭头 ↑', /@click="onMove\(p\.key, -1\)"[\s\S]{0,40}?>↑</.test(panelTemplate), true)
check('有下移箭头 ↓', /@click="onMove\(p\.key, 1\)"[\s\S]{0,40}?>↓</.test(panelTemplate), true)
check('首行 ↑ 置灰', /disabled:\s*idx === 0/.test(panelTemplate), true)
check('末行 ↓ 置灰', /disabled:\s*idx === shownRows\.length - 1/.test(panelTemplate), true)
check('置灰态降透明度', /\.panel-op\.disabled\s*\{[\s\S]{0,120}?opacity:\s*0\.4/.test(panelStyle), true)
check('有「已显示」分组', /已显示（/.test(panelTemplate), true)
check('有「未显示」分组', /未显示（/.test(panelTemplate), true)
check(
  '只有 editable 面板才给展开箭头',
  /v-if="p\.editable"[\s\S]{0,400}?chevronDown/.test(panelTemplate),
  true
)
check('展开箭头是 chevronDown', /name="chevronDown"/.test(panelTemplate), true)
/*
 * ★ 箭头列必须永远占位（用户反馈的 bug）★
 *   以前不可编辑的行不渲染这一格，导致唯一可编辑的「恩格尔系数」
 *   那一行的 ↑↓ 被往左挤了一格，各行的上下箭头不在同一列。
 *   现在无论有没有箭头，.panel-expand 这一格都渲染。
 */
check(
  '展开箭头那一列始终占位（各行 ↑↓ 对齐）',
  /\.panel-expand\s*\{[\s\S]{0,200}?width:\s*\d+rpx/.test(panelStyle),
  true
)
check(
  '不可编辑的行也渲染展开箭头占位',
  /class="panel-expand"[\s\S]{0,200}?v-if="p\.editable"/.test(panelTemplate),
  true
)
check('展开/收起有旋转态', /\.expand-icon\.open\s*\{[\s\S]{0,120}?rotate\(180deg\)/.test(panelStyle), true)
check('设置区里有「食品分类」', /食品分类/.test(panelTemplate), true)
check('顶部说明条已删除（用户要求）', /\.intro-card/.test(panelStyle), false)
check('「选中分类…」提示词已删除', /\.config-hint/.test(panelStyle), false)
check('设置区不再有那段说明文字', /只统计支出一级分类/.test(panelTemplate), false)
check('接了多选分类弹层', /<CategoryMultiPickerSheet/.test(panelTemplate), true)
/*
 * ★ 第 2 条改了：复用「选二级分类」那个弹层的**默认形态** ★
 *   用户原话「复用那个选择二级分类的弹层，为什么没有复用」——
 *   所以要传完整分类列表、**不传 flat**（flat 是给一级分类平铺用的特例）。
 */
check('弹层不再走 flat 平铺模式', /:flat=/.test(panelTemplate), false)
check(
  '弹层传完整分类列表（由组件自己按 parent_id 分组）',
  /:categories="foodPickerCategories"/.test(panelTemplate),
  true
)
check('弹层标题「选择食品分类」', /title="选择食品分类"/.test(panelTemplate), true)
check('选完写 setEngelFoodIds', /setEngelFoodIds\(/.test(PANEL_PAGE_RAW), true)
check('顺序/显隐逻辑复用 utils/statsPanels.js', /from '@\/utils\/statsPanels\.js'/.test(PANEL_PAGE_RAW), true)
check('没有自己再写一套排序逻辑', /const arr = .*order\.slice\(\)/.test(PANEL_PAGE_RAW), false)
check('页面根节点带 wotClass', /<view class="app-page" :class="settingStore\.wotClass"/.test(panelTemplate), true)

/* ==================================== 10. 多选弹层 flat prop 兼容性 */

console.log('\n=== 10. CategoryMultiPickerSheet：flat prop 默认 false ===')

const PICKER = read('components/CategoryMultiPickerSheet.vue')

check('新增 flat prop', /flat:\s*\{\s*type:\s*Boolean,\s*default:\s*false\s*\}/.test(PICKER), true)
check('flat 默认 false（老调用方行为不变）', /flat:\s*\{\s*type:\s*Boolean,\s*default:\s*false\s*\}/.test(PICKER), true)
check('flat 分支在分组逻辑里', /if\s*\(props\.flat\)/.test(PICKER), true)

// 老调用方没有传 flat
const budgetPage = read('pages/settings/budget.vue')
const txnList = read('pages/txn/list.vue')
check('预算页调用未传 flat', /<CategoryMultiPickerSheet[\s\S]{0,400}?\/>/.test(budgetPage) && !/:flat=/.test(budgetPage), true)
check('全部交易页调用未传 flat', !/:flat=/.test(txnList), true)

/* ==================================== 11. 分类管理页已清干净 */

console.log('\n=== 11. pages/settings/category.vue：恩格尔调用已移除 ===')

const CATPAGE = codeOf(read('pages/settings/category.vue'))

check('不再 import refreshEngelFoodCategories', /refreshEngelFoodCategories/.test(CATPAGE), false)
check('不再有 rejudgeEngel 函数与调用', /rejudgeEngel/.test(CATPAGE), false)
check('不再引用 api/engel.js', /@\/api\/engel\.js/.test(CATPAGE), false)

/* ==================================== 12. 深浅色：只用 CSS 变量 */

console.log('\n=== 12. 深浅色适配 ===')

const styleVarsOnly = panelStyle
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .filter((line) => /(background-color|color|border-color|border):/.test(line))
  .filter((line) => /#[0-9a-fA-F]{3,8}\b/.test(line))

/*
 * 白勾是唯一允许的固定色（和 ExcludeFlags / 多选弹层一致）：
 * 主题色实底上只有白色对勾看得清，深浅色模式下都一样。
 */
const badHex = styleVarsOnly.filter((line) => !/#ffffff\b/i.test(line))
check('样式里除了白色对勾没有写死颜色', badHex, [])

/* ============================== 日趋势：点柱子看当天 */

console.log('=== 日趋势：点柱子在标题行正中间显示日期 + 支出 ===')

{
  const page = read('pages/stats/index.vue')

  /*
   * ★ 用户本轮要求 ★
   *   「手点击某个柱的时候，它在和日趋势同一行的正中间
   *   日期+支出金额，不点击则不显示」。
   *   这里把四件事钉住：
   *     1) 柱子可点；
   *     2) 读数在标题行（card-head）里，不是坐标轴里；
   *     3) 没点击时不渲染（v-if）；
   *     4) 居中靠绝对定位（left:50% + translateX），不是 flex；
   *        card-head 必须 relative，否则读数会跑到屏幕外。
   */
  /*
   * ★ 从「点击」改成「按住拖动」（用户再次要求）★
   *   用户原话：「丝滑一点，我在上面滑动他可以随心变这样，松开就不显示了」。
   *   所以断言从「每根柱 @click」翻成：
   *     1) 整片柱子区有一个触摸层，挂着 touchstart/move/end；
   *     2) 没有逐柱的 click 了；
   *     3) 松手（touchend / touchcancel）必须清掉选中。
   */
  check('柱子区有触摸层', /class="daily-touch"/.test(page), true)
  check('按下时选中', /@touchstart="onTrendTouchStart"/.test(page), true)
  check('拖动时跟手变', /@touchmove="onTrendTouchMove"/.test(page), true)
  check('松手时消失', /@touchend="onTrendTouchEnd"/.test(page), true)
  check('取消触摸也消失', /@touchcancel="onTrendTouchEnd"/.test(page), true)
  check('不再逐柱绑 click', /@click="selectBar\(i\)"/.test(page), false)
  check('选中状态用下标存', /const selectedBarIndex = ref\(-1\)/.test(page), true)
  check('选中项有 computed', /const selectedBar = computed/.test(page), true)
  check(
    '读数在标题行里（card-head）',
    /class="card-head"[\s\S]{0,400}?class="head-pick"/.test(page),
    true
  )
  /*
   * ★ 读数从「正中间」改到「靠右」（用户再次要求）★
   *   用户原话：「显示在中间有点丑，靠右对齐替代掉『每日支出』四个字吧，
   *   松手则还原这四个字」。
   *   所以：
   *     1) 读数和副标题是**互斥的两个分支**（v-if / v-else），不是并存；
   *     2) 不再用绝对定位居中。
   */
  check(
    '读数与副标题互斥（v-if / v-else）',
    /v-if="selectedBar" class="head-pick"[\s\S]{0,400}?v-else class="card-sub"/.test(page),
    true
  )
  check(
    '读数不再用绝对定位居中',
    /\.head-pick\s*\{[\s\S]{0,200}?position:\s*absolute/.test(page),
    false
  )
  check(
    '读数靠右（flex 对齐）',
    /\.head-pick\s*\{[\s\S]{0,160}?display:\s*flex[\s\S]{0,160}?flex-shrink:\s*0/.test(page),
    true
  )
  check(
    '松手就清空（不保留最后选中项）',
    /function onTrendTouchEnd\(\) \{\s*selectedBarIndex\.value = -1/.test(page),
    true
  )
  check('换区间后清掉选中', /clearBarPick\(\)/.test(page), true)
  /*
   * ★ 默认不变色 ★
   *   用户只要「点击后显示读数」，没要求把柱子改色。
   *   所以无选中时必须返回原色（不降透明度）；
   *   只有有选中项时才把其余柱变淡。
   */
  check('柱子颜色由 barColor 统一决定', /backgroundColor: d\.expense > 0 \? barColor\(i\)/.test(page), true)
  check(
    '无选中时柱子不变色',
    /if \(selectedBarIndex\.value < 0\) return primaryColor\.value/.test(page),
    true
  )
  check(
    '有选中时其余柱变淡',
    /return selectedBarIndex\.value === i \? primaryColor\.value : primaryColor\.value \+ '66'/.test(page),
    true
  )
  check('坐标轴只剩首尾两个日期', /axis-pick/.test(page), false)
}

/* ==================================== 13. Top 10 图标与标签 */

console.log('\n=== 13. Top 10 图标与标签 ===')

const statsPageSrc = read('pages/stats/index.vue')
const statsApiSrc = read('api/stats.js')

check(
  'Top 10 每行显示分类图标',
  /<TxnIcon[\s\S]{0,160}?:icon="t\.category_icon"/.test(statsPageSrc),
  true
)
check('Top 10 每行显示标签', /v-for="tag in t\.tags"/.test(statsPageSrc), true)
check(
  'Top 10 标签样式与流水行一致',
  /tagBadgeStyle\(tag\)/.test(statsPageSrc) &&
    /backgroundColor:\s*c \+ '22', color:\s*c, borderColor:\s*c/.test(statsPageSrc),
  true
)
check(
  'Top 10 标签一次 IN 查询取回',
  /SELECT tt\.txn_id AS txn_id, tg\.id, tg\.name, tg\.color/.test(statsApiSrc),
  true
)
check('Top 10 数据返回 tags 数组', /tags: tagMap\[r\.id\] \|\| \[\]/.test(statsApiSrc), true)

/* ============================== 储蓄率：结余必须带负号 */

check(
  '储蓄率本区间结余带负号',
  /signedWanYuan\(savings\.balance\)/.test(statsPageSrc),
  true
)
check(
  '储蓄率全部结余带负号',
  /signedWanYuan\(savingsAll\.balance\)/.test(statsPageSrc),
  true
)

/* ============================== 平均值：列名只在表头 */

{
  check('平均值有表头行', /class="cat-avg-head"/.test(statsPageSrc), true)
  check('表头写日均 / 笔均', /class="cat-avg-col">日均/.test(statsPageSrc) && /class="cat-avg-col">笔均/.test(statsPageSrc), true)
  check('行内不再重复日均标签', /cat-avg-label/.test(statsPageSrc), false)
  check('行内两列数字', /class="cat-avg-cell"/.test(statsPageSrc), true)
  check('列宽固定 150rpx', /\.cat-avg-cell \{[^}]*width: 150rpx/.test(statsPageSrc), true)
  check('表头与行共用列宽', /\.cat-avg-col \{[^}]*width: 150rpx/.test(statsPageSrc), true)
}

/* ==================================== 14. 分类 / 账户色块 */

console.log('\n=== 14. 分类 / 账户色块 ===')

check('分类 / 账户使用圆角矩形色块', /class="rank-bar"/.test(statsPageSrc), true)
check('不再使用小圆点', /rank-dot/.test(statsPageSrc), false)
check(
  '色块尺寸与标签管理一致',
  /\.rank-bar\s*\{[\s\S]{0,120}?width:\s*16rpx;[\s\S]{0,80}?height:\s*16rpx;[\s\S]{0,80}?border-radius:\s*4rpx/.test(statsPageSrc),
  true
)

/* ==================================== 输出 */

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`)
if (fail > 0) process.exit(1)
