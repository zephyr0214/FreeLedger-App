/**
 * 统计页「热力图」面板：显示全年、样式与个人信息页一致、少于 30 天不显示
 *
 *   node scripts/test-stats-heatmap.mjs
 */

import { readFileSync } from 'fs'
import { join, dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import { dayCountInclusive } from '../utils/date.js'
import { STATS_PANEL_DEFS } from '../utils/statsPanels.js'
import { buildYearHeatBlocks } from '../utils/heatmap.js'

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

/* ------------------------------------------ 2. 面板定义 */

console.log('=== 面板定义 ===')

{
  const def = STATS_PANEL_DEFS.find((d) => d.key === 'heatmap')
  check('有热力图面板', !!def, true)
  check('面板名称', def && def.name, '热力图')
  check('不需要展开设置', def && def.editable, false)
  check('说明写清楚 30 天门槛', /30 天/.test(def && def.desc), true)
}

/* ------------------------------------------ 3. 统计页接线 */

console.log('=== 统计页：全年热力图 + 30 天门槛 ===')

{
  const stats = read('pages/stats/index.vue')

  check('引入 YearHeatmap', /import YearHeatmap from '@\/components\/YearHeatmap\.vue'/.test(stats), true)
  check('注册 YearHeatmap', /YearHeatmap \}/.test(stats), true)
  check('不再使用 RangeHeatmap', /RangeHeatmap/.test(stats), false)

  check('计算区间天数', /heatmapDayCount = computed/.test(stats), true)
  check('模板按 30 天门槛隐藏', /heatmapDayCount >= 30/.test(stats), true)
  check('只查可见面板', /heatmap: panelVisible\('heatmap'\) && heatmapDayCount\.value >= 30/.test(stats), true)

  check('读取整年日汇总', /getYearDailyTotals/.test(stats), true)
  check('读取年份边界', /getBookkeepingYearRange/.test(stats), true)
  check('按年查询（不按区间）', /show\.heatmap \? getYearDailyTotals\(String\(heatYear\.value\)\)/.test(stats), true)
  check('热力图为嵌入模式', /embedded/.test(stats), true)
  check('热力图年份跟随区间', /syncHeatYearFromRange/.test(stats), true)
  check('年份箭头可切换', /@year-change="onHeatYearChange"/.test(stats), true)
  check('range 暴露给模板', /rangeLabel, range,/.test(stats), true)

  // 旧「只画区间」的实现不应再出现
  check('不再按区间聚合', /getDailyTotalsRange/.test(stats), false)
  check('不再传区间按日数据', /:day-data="rangeDaily"/.test(stats), false)
}

/* ------------------------------------------ 4. YearHeatmap 嵌入模式 */

console.log('=== YearHeatmap：嵌入统计页卡片 ===')

{
  const comp = read('components/YearHeatmap.vue')
  check('有 embedded prop', /embedded: \{ type: Boolean, default: false \}/.test(comp), true)
  check('嵌入时不显示自己的标题', /v-if="!embedded" class="heat-title"/.test(comp), true)
  check('嵌入时去掉卡片底色', /\.heat-card\.is-embedded \{[^}]*background-color: transparent/.test(comp), true)
  check('仍是两半年块', /buildYearHeatBlocks/.test(comp), true)
  check('每格正方形', /\.heat-cell \{[^}]*aspect-ratio: 1/.test(comp), true)
}

/* ------------------------------------------ 5. 全年数据接口 */

console.log('=== 全年数据接口 ===')

{
  const api = read('api/transaction.js')
  check('有按年日汇总接口', /export async function getYearDailyTotals/.test(api), true)
  check('按 year_key 过滤', /getDailyTotalsByWhere\('year_key = \?'/.test(api), true)
  check('有记账年份范围接口', /export async function getBookkeepingYearRange/.test(api), true)
  check('不再有区间聚合接口', /export async function getDailyTotalsRange/.test(api), false)
}

/* ------------------------------------------ 6. 全年布局仍可生成 */

console.log('=== 全年布局（与个人信息页一致）===')

{
  const today = new Date(2026, 10, 30)
  const blocks = buildYearHeatBlocks(2026, {}, today)
  check('今年 7~12 月：两块', blocks.length, 2)
  check('上块 h2', blocks[0].key, 'h2')
  check('下块 h1', blocks[1].key, 'h1')
  check('未来日期也显示（12-31）', blocks[0].weeks.flatMap((w) => w.cells).some((c) => c.key === '2026-12-31' && c.inBlock), true)
}

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`)
if (fail > 0) process.exit(1)
