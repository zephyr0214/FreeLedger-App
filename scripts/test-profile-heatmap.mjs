/**
 * 个人信息页统计与年度热力图
 *
 *   node scripts/test-profile-heatmap.mjs
 *
 * 锁定本轮三项改动：
 *   1. 交易详情页新增「账户余额」一行（转账显示转出 → 转入）
 *   2. 「我的」页统计条、数据管理页顶部统计栏删除
 *   3. 统计数字整合到个人信息页 2×2，下方年度热力图（可切年份 + 动态范围）
 */

import { readFileSync } from 'fs'
import { join, dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import {
  heatThresholds, heatLevelOf, buildYearHeatWeeks, yearHeatTotal
} from '../utils/heatmap.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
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

/* ------------------------------------------ 1. 交易详情余额行 */

console.log('=== 交易详情：账户余额行 ===')

{
  const detail = read('pages/txn/detail.vue')
  check('详情页导入余额格式化工具', /import \{ formatTxnBalance \}/.test(detail), true)
  check('详情页有账户余额行', /row-label">账户余额/.test(detail), true)
  check('余额为空时整行隐藏', /v-if="balanceLabel" class="row"/.test(detail), true)
  check('computed 暴露给模板', /balanceLabel,/.test(detail), true)
}

/* ------------------------------------------ 2. 旧统计栏删除 */

console.log('=== 我的页 / 数据管理页：统计栏已迁走 ===')

{
  const mine = read('pages/mine/index.vue')
  check('我的页模板不再显示总笔数', /stats\.txnCount/.test(mine), false)
  check('我的页不再有 data-row', /class="data-row"/.test(mine), false)
  check('我的页不再查 COUNT(*) 统计', /SELECT COUNT\(\*\) AS c FROM txn/.test(mine), false)
  check('我的页仍保留备份提示', /loadBackupHint/.test(mine), true)
  check('我的页不再引用 queryOne', /from '@\/api\/db\/index\.js'/.test(mine), false)

  const data = read('pages/settings/data.vue')
  check('数据管理不再有统计卡', /class="stat-card"/.test(data), false)
  check('数据管理不再有 counts 状态', /const counts = ref/.test(data), false)
  check('数据管理不再查统计', /SELECT COUNT\(\*\) AS c FROM txn/.test(data), false)
  check('数据管理仍扫历史文件', /loadDataManager/.test(data), true)
}

/* ------------------------------------------ 3. 个人信息页 2×2 + 热力图 */

console.log('=== 个人信息页：四宫格 + 年度热力图 ===')

{
  const profile = read('pages/settings/profile.vue')
  check('引入 YearHeatmap', /import YearHeatmap from '@\/components\/YearHeatmap\.vue'/.test(profile), true)
  check('有 2×2 统计网格', /class="stats-grid"/.test(profile), true)
  check('每格一个统计项', /v-for="s in statItems"/.test(profile), true)
  check('总笔数在个人信息页', /label: '总笔数'/.test(profile), true)
  check('账户在个人信息页', /label: '账户'/.test(profile), true)
  check('记账天数在个人信息页', /label: '记账天数'/.test(profile), true)
  check('分类和标签合并一格', /label: '分类 \/ 标签'/.test(profile), true)
  check('两列宽度用 calc(50% - 8rpx)', /width: calc\(50% - 8rpx\)/.test(profile), true)
  check('传入年份范围', /:min-year="minYear"/.test(profile) && /:max-year="maxYear"/.test(profile), true)
  check('监听年份切换', /@year-change="onYearChange"/.test(profile), true)

  const heat = read('components/YearHeatmap.vue')
  check('热力图组件存在', /name: 'YearHeatmap'/.test(heat), true)
  check('GitHub 样式：按周列渲染', /v-for="\(week, wi\) in weeks"/.test(heat), true)
  check('周一到周日 7 行', /const weekdayLabels = \['一', '', '三', '', '五', '', '日'\]/.test(heat), true)
  check('月份标签挂在周列上', /v-for="\(week, i\) in weeks"[\s\S]{0,200}?week\.label/.test(heat), true)
  check('左右切换年份', /prevYear/.test(heat) && /nextYear/.test(heat), true)
  check('禁用边界判断', /year <= minYear/.test(heat) && /year >= maxYear/.test(heat), true)

  const api = read('api/transaction.js')
  check('有按年日汇总接口', /export async function getYearDailyTotals/.test(api), true)
  check('按 year_key 过滤', /WHERE year_key = \? AND deleted_at IS NULL/.test(api), true)
  check('有记账年份范围接口', /export async function getBookkeepingYearRange/.test(api), true)
  check('范围取最早流水年份', /SELECT MIN\(occurred_day\)/.test(api), true)
}

/* ------------------------------------------ 4. 纯函数：阈值 / 动态范围 */

console.log('=== 热力图阈值（动态范围）===')

{
  const data = {
    '2026-01-01': { expense: 100 },
    '2026-01-02': { expense: 200 },
    '2026-01-03': { expense: 300 },
    '2026-01-04': { expense: 400 }
  }
  const t = heatThresholds(data)
  check('四个分位阈值', t.length, 4)
  check('25 分位', t[0], 100)
  check('50 分位', t[1], 200)
  check('75 分位', t[2], 300)
  check('95 分位', t[3], 400)

  check('0 支出是 0 档', heatLevelOf(0, t), 0)
  check('等于 t1 是 1 档', heatLevelOf(100, t), 1)
  check('等于 t2 是 2 档', heatLevelOf(200, t), 2)
  check('等于 t3 是 3 档', heatLevelOf(300, t), 3)
  check('超过 t3 是 4 档', heatLevelOf(301, t), 4)
  check('空数据全是 0 档', heatThresholds({}), [0, 0, 0, 0])

  check('全年支出合计', yearHeatTotal(data), 1000)
}

console.log('=== GitHub 周列布局 ===')

{
  const today = new Date(2026, 10, 30) // 2026-11-30 周一
  const weeks = buildYearHeatWeeks(2026, {}, today)

  /*
   * 2026-01-01 是周四 → 网格从 2025-12-29（周一）开始；
   * 到 2026-11-30 共 337 天 → 49 列。
   */
  check('今年 49 个周列', weeks.length, 49)
  check('每列固定 7 格', weeks.every((w) => w.cells.length === 7), true)
  check('首格是去年补齐的周一', weeks[0].cells[0].key, 'out-0-0')
  check('首格不属于今年', weeks[0].cells[0].inYear, false)
  check('1 月 1 日在第一列', weeks[0].cells[3].key, '2026-01-01')
  check('1 月标签在第一列', weeks[0].label, '1月')

  check('最后一列从今天开始', weeks[weeks.length - 1].cells[0].key, '2026-11-30')
  check('今天之后的格子标为未来', weeks[weeks.length - 1].cells[1].future, true)
  check('未来格子不着色', weeks[weeks.length - 1].cells[1].level, 0)

  const labels = weeks.map((w) => w.label).filter(Boolean)
  check('今年有 11 个月份标签', labels.length, 11)
  check('最后标签是 11 月', labels[labels.length - 1], '11月')
}

console.log('=== 往年画满 12 个月 ===')

{
  const today = new Date(2026, 10, 30)
  const weeks = buildYearHeatWeeks(2025, {}, today)
  const all = weeks.flatMap((w) => w.cells)

  check('2025 年覆盖到 12-31', all.some((c) => c.key === '2025-12-31'), true)
  check('2025 年覆盖到 12 月标签', weeks.some((w) => w.label === '12月'), true)
  check('跨年补位不属于 2025', all.some((c) => c.inYear === false), true)
  check('每列固定 7 格', weeks.every((w) => w.cells.length === 7), true)

  // 2024 是闰年，2 月 29 日必须在
  const leap = buildYearHeatWeeks(2024, {}, today).flatMap((w) => w.cells)
  check('闰年 2 月 29 日存在', leap.some((c) => c.key === '2024-02-29'), true)

  const future = buildYearHeatWeeks(2027, {}, today)
  check('未来年份不出周列', future, [])
}

console.log('=== 格子档位跟着当年数据走 ===')

{
  const today = new Date(2026, 10, 30)
  const dayData = {
    '2026-01-01': { expense: 10, count: 1 },
    '2026-01-02': { expense: 20, count: 1 },
    '2026-01-03': { expense: 30, count: 1 },
    '2026-01-04': { expense: 40, count: 1 }
  }
  const cells = buildYearHeatWeeks(2026, dayData, today).flatMap((w) => w.cells)
  const byKey = Object.fromEntries(cells.filter((c) => c.inYear).map((c) => [c.key, c]))
  check('低支出 1 档', byKey['2026-01-01'].level, 1)
  check('最高支出 4 档', byKey['2026-01-04'].level, 4)
  check('没记录的日子 0 档', byKey['2026-01-05'].level, 0)
  check('格子带当天笔数', byKey['2026-01-01'].count, 1)
}

console.log('=== 账户 / 标签跳统计：自定义起止日期 ===')

{
  const nav = read('utils/statsFilterNav.js')
  check('导航支持 startDay / endDay', /startDay/.test(nav) && /endDay/.test(nav), true)
  check('日期格式校验 YYYY-MM-DD', /\\d\{4\}-\\d\{2\}-\\d\{2\}/.test(nav), true)

  const stats = read('pages/stats/index.vue')
  check('统计页消费自定义区间', /payload\.startDay && payload\.endDay/.test(stats), true)
  check('切到 custom 模式', /dateMode\.value = 'custom'/.test(stats), true)
  check('写入起始日', /customStart\.value = String\(payload\.startDay\)/.test(stats), true)
  check('写入结束日', /customEnd\.value = String\(payload\.endDay\)/.test(stats), true)

  const acc = read('pages/account/detail.vue')
  check('账户详情查流水起止', /getAccountTxnRange/.test(acc), true)
  check('账户跳统计传自定义区间', /dateMode: 'custom', startDay: r\.firstDay, endDay: r\.lastDay/.test(acc), true)

  const tag = read('pages/settings/tag-detail.vue')
  check('标签跳统计传自定义区间', /dateMode: 'custom', startDay: r\.firstDay, endDay: r\.lastDay/.test(tag), true)

  const api = read('api/transaction.js')
  check('账户起止接口存在', /export async function getAccountTxnRange/.test(api), true)
  check('账户起止含转入方', /OR t\.to_account_id = \?/.test(api), true)
}

console.log('=== 首页概览：今日收支已删除 ===')

{
  const home = read('pages/index/index.vue')
  check('模板不再显示今日支出', /ov-top-label">今日支出/.test(home), false)
  check('模板不再显示今日收入', /ov-item-label">今日收入/.test(home), false)
  check('不再读 todayExpense', /overview\.todayExpense/.test(home), false)
  check('不再读 todayIncome', /overview\.todayIncome/.test(home), false)
  check('本月支出金额仍在', /ov-top[\s\S]{0,300}?overview\.monthExpense/.test(home), true)
  check('支出不再带文字标签', /ov-top-label/.test(home), false)
  check('收入 / 结余两格左对齐', /\.ov-sub-item \{[^}]*align-items: flex-start/.test(home), true)
  check('收入仍在', /class="ov-sub-label">收入/.test(home), true)
  check('结余仍在', /class="ov-sub-label">结余/.test(home), true)
}

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`)
if (fail > 0) process.exit(1)
