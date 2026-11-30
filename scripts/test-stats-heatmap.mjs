/**
 * 统计页「热力图」面板：全年、任何区间都显示、样式与个人信息页一致
 *
 *   node scripts/test-stats-heatmap.mjs
 */

import { readFileSync } from 'fs'
import { join, dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import { STATS_PANEL_DEFS } from '../utils/statsPanels.js'
import { buildYearHeatBlocks, HEAT_ALPHAS } from '../utils/heatmap.js'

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

/* ------------------------------------------ 1. 面板定义 */

console.log('=== 面板定义 ===')

{
  const def = STATS_PANEL_DEFS.find((d) => d.key === 'heatmap')
  check('有热力图面板', !!def, true)
  check('面板名称', def && def.name, '热力图')
  check('说明只写全年', def && def.desc, '全年每天的支出深浅')
  check('说明不再提 30 天', /30 天/.test(def && def.desc), false)
  check('不需要展开设置', def && def.editable, false)
}

/* ------------------------------------------ 2. 统计页接线 */

console.log('=== 统计页：全年热力图，任何区间都显示 ===')

{
  const stats = read('pages/stats/index.vue')

  check('引入 YearHeatmap', /import YearHeatmap from '@\/components\/YearHeatmap\.vue'/.test(stats), true)
  check('注册 YearHeatmap', /YearHeatmap \}/.test(stats), true)
  check('不再使用 RangeHeatmap', /RangeHeatmap/.test(stats), false)

  check('不再计算区间天数', /heatmapDayCount/.test(stats), false)
  check('不再有 30 天门槛', /heatmapDayCount\.value >= 30/.test(stats), false)
  check('面板只看显隐开关', /v-if="panelVisible\('heatmap'\)"/.test(stats), true)
  check('加载只看显隐开关', /heatmap: panelVisible\('heatmap'\)/.test(stats), true)

  check('读取整年日汇总', /getYearDailyTotals/.test(stats), true)
  check('读取年份边界', /getBookkeepingYearRange/.test(stats), true)
  check('按年查询（不按区间）', /show\.heatmap \? getYearDailyTotals\(String\(heatYear\.value\)\)/.test(stats), true)
  check('热力图为嵌入模式', /embedded/.test(stats), true)
  check('面板标题由组件头部渲染', /title="热力图"/.test(stats), true)
  check('不再显示「全年」小字', /class="card-sub">全年/.test(stats), false)
  check('热力图年份跟随区间', /syncHeatYearFromRange/.test(stats), true)
  check('年份箭头可切换', /@year-change="onHeatYearChange"/.test(stats), true)
  check('range 暴露给模板', /rangeLabel, range,/.test(stats), true)

  check('不再按区间聚合', /getDailyTotalsRange/.test(stats), false)
}

/* ------------------------------------------ 3. YearHeatmap 嵌入 + 配色 */

console.log('=== YearHeatmap：嵌入模式与四档配色 ===')

{
  const comp = read('components/YearHeatmap.vue')
  check('有 embedded prop', /embedded: \{ type: Boolean, default: false \}/.test(comp), true)
  check('标题可通过 title 传入', /title: \{ type: String, default: '年度热力图' \}/.test(comp), true)
  check('标题在头部左侧', /class="heat-title">\{\{ title \}\}/.test(comp), true)
  check('年份切换在头部右侧', /class="heat-head"[\s\S]{0,400}?class="year-switch"/.test(comp), true)
  check('嵌入时去掉卡片底色', /\.heat-card\.is-embedded \{[^}]*background-color: transparent/.test(comp), true)
  check('仍是两半年块', /buildYearHeatBlocks/.test(comp), true)
  check('每格正方形', /\.heat-cell \{[^}]*aspect-ratio: 1/.test(comp), true)
  check('使用共享档位透明度', /HEAT_ALPHAS/.test(comp), true)
}

console.log('=== 四档透明度差异明显 ===')

{
  check('五档（含 0 档）', HEAT_ALPHAS.length, 5)
  check('0 档透明', HEAT_ALPHAS[0], 0)
  let rising = true
  for (let i = 2; i < HEAT_ALPHAS.length; i++) {
    if (HEAT_ALPHAS[i] <= HEAT_ALPHAS[i - 1]) rising = false
  }
  check('档位递增', rising, true)
  check('最深一档接近实色', HEAT_ALPHAS[4] >= 0.85, true)
  check('每档间隔至少 0.15', HEAT_ALPHAS.every((a, i) => i === 0 || a - HEAT_ALPHAS[i - 1] >= 0.15), true)
}

/* ------------------------------------------ 4. 全年布局 */

console.log('=== 全年布局（与个人信息页一致）===')

{
  const today = new Date(2026, 10, 30)
  const blocks = buildYearHeatBlocks(2026, {}, today)
  check('今年 7~12 月：两块', blocks.length, 2)
  check('上块 h2', blocks[0].key, 'h2')
  check('下块 h1', blocks[1].key, 'h1')
  check('未来日期也显示（12-31）', blocks[0].weeks.flatMap((w) => w.cells).some((c) => c.key === '2026-12-31' && c.inBlock), true)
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

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`)
if (fail > 0) process.exit(1)
