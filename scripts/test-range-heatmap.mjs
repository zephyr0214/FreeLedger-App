/**
 * 统计页「热力图」面板：只画所选区间，少于 30 天不绘制
 *
 *   node scripts/test-range-heatmap.mjs
 */

import { readFileSync } from 'fs'
import { join, dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import { dayCountInclusive } from '../utils/date.js'
import { buildRangeHeatWeeks } from '../utils/heatmap.js'
import { STATS_PANEL_DEFS } from '../utils/statsPanels.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf-8')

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

/* ------------------------------------------ 1. 天数 */

console.log('=== 含首尾的天数 ===')

check('30 天区间', dayCountInclusive('2026-01-01', '2026-01-30'), 30)
check('31 天整月', dayCountInclusive('2026-01-01', '2026-01-31'), 31)
check('同一天 = 1 天', dayCountInclusive('2026-01-01', '2026-01-01'), 1)
check('跨月', dayCountInclusive('2026-01-15', '2026-02-15'), 32)
check('空区间 = 0', dayCountInclusive('', '2026-01-31'), 0)
check('全部时间 = 0', dayCountInclusive('', ''), 0)

/* ------------------------------------------ 2. 区间周列 */

console.log('=== 少于 30 天不画 ===')

{
  const r = buildRangeHeatWeeks('2026-01-01', '2026-01-29', {})
  check('29 天没有周列', r.weeks, [])
  check('天数仍然返回', r.days, 29)

  const r2 = buildRangeHeatWeeks('', '', {})
  check('空区间不画', r2.weeks, [])
}

console.log('=== 30 天正常绘制 ===')

{
  const start = '2026-01-01'
  const end = '2026-01-30'
  const r = buildRangeHeatWeeks(start, end, {
    '2026-01-01': { expense: 1000, count: 1 },
    '2026-01-02': { expense: 2000, count: 1 }
  })

  check('30 天有周列', r.weeks.length > 0, true)
  check('每列 7 格', r.weeks.every((w) => w.cells.length === 7), true)

  const cells = r.weeks.flatMap((w) => w.cells)
  const inRange = cells.filter((c) => c.inRange)
  check('区间内恰好 30 天', inRange.length, 30)
  check('区间内没有区间外日期', inRange.every((c) => c.key >= start && c.key <= end), true)
  check('区间外是补位格', cells.some((c) => !c.inRange && c.key.startsWith('pad-')), true)

  check('第一周标起始月份', r.weeks[0].label, '1月')
}

console.log('=== 跨月标签 ===')

{
  const r = buildRangeHeatWeeks('2026-01-15', '2026-02-20', {})
  check('37 天正常绘制', r.days, 37)
  check('第一周标 1 月', r.weeks[0].label, '1月')
  check('出现 2 月标签', r.weeks.some((w) => w.label === '2月'), true)
}

console.log('=== 颜色档位跟随区间数据 ===')

{
  const data = {
    '2026-01-01': { expense: 100 },
    '2026-01-02': { expense: 200 },
    '2026-01-03': { expense: 300 },
    '2026-01-04': { expense: 400 }
  }
  const r = buildRangeHeatWeeks('2026-01-01', '2026-01-30', data)
  const cells = r.weeks.flatMap((w) => w.cells).filter((c) => c.inRange)
  const byKey = Object.fromEntries(cells.map((c) => [c.key, c]))
  check('最低支出 1 档', byKey['2026-01-01'].level, 1)
  check('最高支出 4 档', byKey['2026-01-04'].level, 4)
  check('没记录的日子 0 档', byKey['2026-01-05'].level, 0)
}

/* ------------------------------------------ 3. 面板定义与页面接线 */

console.log('=== 面板定义 ===')

{
  const def = STATS_PANEL_DEFS.find((d) => d.key === 'heatmap')
  check('有热力图面板', !!def, true)
  check('面板名称', def && def.name, '热力图')
  check('不需要展开设置', def && def.editable, false)
}

console.log('=== 统计页：按区间加载、少于 30 天隐藏 ===')

{
  const stats = read('pages/stats/index.vue')
  check('引入 RangeHeatmap', /import RangeHeatmap from '@\/components\/RangeHeatmap\.vue'/.test(stats), true)
  check('注册 RangeHeatmap', /RangeHeatmap \}/.test(stats), true)
  check('引入区间日汇总接口', /getDailyTotalsRange/.test(stats), true)
  check('计算区间天数', /heatmapDayCount = computed/.test(stats), true)
  check('模板按 30 天门槛隐藏', /heatmapDayCount >= 30/.test(stats), true)
  check('只查可见面板', /heatmap: panelVisible\('heatmap'\) && heatmapDayCount\.value >= 30/.test(stats), true)
  check('传入区间起止', /:start-day="range\.startDay"/.test(stats) && /:end-day="range\.endDay"/.test(stats), true)
  check('range 暴露给模板', /rangeLabel, range,/.test(stats), true)
  check('传入按日数据', /:day-data="rangeDaily"/.test(stats), true)
}

console.log('=== RangeHeatmap 组件 ===')

{
  const comp = read('components/RangeHeatmap.vue')
  check('组件存在', /name: 'RangeHeatmap'/.test(comp), true)
  check('默认最少 30 天', /minDays: \{ type: Number, default: 30 \}/.test(comp), true)
  check('使用纯函数算周列', /buildRangeHeatWeeks/.test(comp), true)
  check('没有周列就不渲染', /v-if="weeks\.length"/.test(comp), true)
  check('长区间横向滚动', /scroll-x/.test(comp), true)
  check('格子最小 12rpx', /Math\.max\(12/.test(comp), true)
  check('格子最大 56rpx', /Math\.min\(56/.test(comp), true)
  check('区间外补位格透明', /inRange \? colorOf/.test(comp), true)
}

console.log('=== API：按区间聚合 ===')

{
  const api = read('api/transaction.js')
  check('区间日汇总接口存在', /export async function getDailyTotalsRange/.test(api), true)
  check('按 occurred_day 过滤', /occurred_day >= \? AND occurred_day <= \?/.test(api), true)
  check('统计口径排除不计收支', /exclude_from_stats, 0\) = 0/.test(api), true)
}

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`)
if (fail > 0) process.exit(1)
