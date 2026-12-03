/**
 * 个人信息页统计与年度热力图
 *
 *   node scripts/test-profile-heatmap.mjs
 *
 * 锁定这些改动：
 *   1. 交易详情页新增「账户余额」一行（转账显示转出 → 转入）
 *   2. 「我的」页统计条、数据管理页顶部统计栏删除
 *   3. 统计数字整合到个人信息页：2 列 × 3 行，文字在左、数字在右
 *   4. 年度热力图：GitHub 样式、按天着色，拆成 1~6 / 7~12 两块，格子正方形
 */

import { readFileSync } from 'fs'
import { join, dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import {
  heatThresholds, heatLevelOf, buildYearHeatBlocks, yearHeatTotal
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

/* ------------------------------------------ 3. 个人信息页统计 */

console.log('=== 个人信息页：2 列 × 3 行统计 ===')

{
  const profile = read('pages/settings/profile.vue')

  const order = ['记账天数', '总笔数', '账户', '标签', '分类', '周期']
  let cursor = -1
  let ordered = true
  for (const label of order) {
    const idx = profile.indexOf(`label: '${label}'`)
    if (idx === -1 || idx < cursor) ordered = false
    cursor = idx
  }
  check('六项按指定顺序排列', ordered, true)
  check('分类只显示总数', /label: '一级\/二级分类'/.test(profile), false)
  check('分类统计不带 parent_id 拆分', /categoryRootCount|categoryChildCount/.test(profile), false)

  check('每格文字在左、数字在右', /\.stat-cell \{[^}]*flex-direction: row[\s\S]{0,200}?justify-content: space-between/.test(profile), true)
  check('文字左对齐（不设右对齐）', /\.stat-label \{[^}]*text-align: right/.test(profile), false)
  check('数字靠右对齐', /\.stat-value \{[^}]*text-align: right/.test(profile), true)
  check('两列宽度用 calc(50% - 8rpx)', /width: calc\(50% - 8rpx\)/.test(profile), true)
  check('模板先文字后数字', /class="stat-label">\{\{ s\.label \}\}[\s\S]{0,120}?class="stat-value"/.test(profile), true)

  check('统计总笔数', /COUNT\(\*\) AS c FROM txn WHERE deleted_at IS NULL/.test(profile), true)
  check('统计记账天数', /COUNT\(DISTINCT occurred_day\)/.test(profile), true)
  check('统计标签', /FROM tag WHERE deleted_at IS NULL/.test(profile), true)
  check('统计分类', /FROM category WHERE deleted_at IS NULL/.test(profile), true)
  check('统计周期', /FROM cycle WHERE deleted_at IS NULL/.test(profile), true)
  check('传入年份范围', /:min-year="minYear"/.test(profile) && /:max-year="maxYear"/.test(profile), true)
  check('监听年份切换', /@year-change="onYearChange"/.test(profile), true)
}

/* ------------------------------------------ 4. 热力图组件 */

console.log('=== 年度热力图：两块 GitHub 网格 ===')

{
  const heat = read('components/YearHeatmap.vue')
  check('热力图组件存在', /name: 'YearHeatmap'/.test(heat), true)
  check('按半年块渲染', /v-for="block in blocks"/.test(heat), true)
  check('不显示 1-6月 / 7-12月 标题', /block-label/.test(heat), false)
  check('块内按周列渲染', /v-for="\(week, wi\) in block\.weeks"/.test(heat), true)
  check('周一 / 周三 / 周五 / 周日刻度', /const weekdayLabels = \['一', '', '三', '', '五', '', '日'\]/.test(heat), true)
  check('每格是正方形', /\.heat-cell \{[^}]*aspect-ratio: 1/.test(heat), true)
  check('左右切换年份', /prevYear/.test(heat) && /nextYear/.test(heat), true)
  check('禁用边界判断', /year <= minYear/.test(heat) && /year >= maxYear/.test(heat), true)

  const api = read('api/transaction.js')
  check('有按年日汇总接口', /export async function getYearDailyTotals/.test(api), true)
  check('按 year_key 过滤', /getDailyTotalsByWhere\('year_key = \?'/.test(api), true)
  check('有记账年份范围接口', /export async function getBookkeepingYearRange/.test(api), true)
  check('范围取最早流水年份', /SELECT MIN\(occurred_day\)/.test(api), true)

  /*
   * ★ 卡片材质与全 App 统一 ★
   *   个人信息页的统计格和热力图原来各写 20rpx 圆角、无描边，
   *   和设置页其它卡片放在一起像另一种控件。
   *   现在统一由 App.vue 的全局卡片材质提供底色 / 描边 / 圆角 / 阴影；
   *   统计页的嵌入模式必须把描边和阴影再让出去，避免双层边框。
   */
  const app = read('App.vue')
  check('统计格纳入全局卡片材质', /body \.app-page \.stat-cell/.test(app), true)
  check('热力图纳入全局卡片材质', /body \.app-page \.heat-card/.test(app), true)
  check('深色模式也覆盖统计格', /wot-theme-dark \.stat-cell/.test(app), true)
  check('深色模式也覆盖热力图', /wot-theme-dark \.heat-card/.test(app), true)
  check(
    '嵌入统计页时去掉描边',
    /\.heat-card\.is-embedded \{[^}]*border: none/.test(heat),
    true
  )
  check(
    '嵌入统计页时去掉阴影',
    /\.heat-card\.is-embedded \{[^}]*box-shadow: none/.test(heat),
    true
  )
}

/* ------------------------------------------ 5. 纯函数：阈值 / 分块 / 动态范围 */

console.log('=== 热力图阈值 ===')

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
  check('最大分位', t[3], 400)

  check('0 支出是 0 档', heatLevelOf(0, t), 0)
  check('等于 t1 是 1 档', heatLevelOf(100, t), 1)
  check('等于 t2 是 2 档', heatLevelOf(200, t), 2)
  check('等于 t3 是 3 档', heatLevelOf(300, t), 3)
  check('超过 t3 是 4 档', heatLevelOf(301, t), 4)
  check('空数据全是 0 档', heatThresholds({}), [0, 0, 0, 0])
  check('全年支出合计', yearHeatTotal(data), 1000)

  /*
   * ★ 自适应分组区间 ★
   *   最后一档从 95 分位改成 100 分位：最大值也要落在 4 档，
   *   这样四档各覆盖约 1/4 的数据，不会再出现「几乎全是浅色」。
   */
  const skew = {}
  for (let i = 1; i <= 10; i++) skew[`2026-02-${String(i).padStart(2, '0')}`] = { expense: i * 10 }
  const ts = heatThresholds(skew)
  check('最大分位就是最大值', ts[3], 100)
  check('最大值落在 4 档', heatLevelOf(100, ts), 4)
  check('高于 75 分位用最深色', heatLevelOf(90, ts), 4)
  check('75 分位本身是 3 档', heatLevelOf(80, ts), 3)
  check('前 25% 用最浅色', heatLevelOf(10, ts), 1)

  const cal = read('components/CalendarGrid.vue')
  check('月历共用热力阈值', /heatThresholds/.test(cal), true)
  check('月历共用档位透明度', /HEAT_ALPHAS/.test(cal), true)
  check('个人页热力共用档位透明度',
    /HEAT_ALPHAS/.test(read('components/YearHeatmap.vue')), true)
}

console.log('=== 今年 7~12 月：下半年在上、上半年在下 ===')

{
  const today = new Date(2026, 10, 30) // 2026-11-30
  const blocks = buildYearHeatBlocks(2026, {}, today)

  check('两块', blocks.length, 2)
  check('上面的块是 7-12 月', blocks[0].key, 'h2')
  check('下面的块是 1-6 月', blocks[1].key, 'h1')
  check('每列固定 7 格', blocks.every((b) => b.weeks.every((w) => w.cells.length === 7)), true)

  const h2 = blocks[0].weeks.flatMap((w) => w.cells)
  const h1 = blocks[1].weeks.flatMap((w) => w.cells)

  check('下半年从 7 月 1 日开始', h2.some((c) => c.key === '2026-07-01' && c.inBlock), true)
  check('下半年画满到 12 月 31 日（未来也显示）', h2.some((c) => c.key === '2026-12-31' && c.inBlock), true)
  check('未来日期是空白格', h2.find((c) => c.key === '2026-12-31').level, 0)
  check('上半年画到 6 月 30 日', h1.some((c) => c.key === '2026-06-30' && c.inBlock), true)
  check('上半年不会画进 7 月', h1.some((c) => c.inBlock && c.key.startsWith('2026-07')), false)

  check('上半年有 1 月标签', blocks[1].weeks.some((w) => w.label === '1月'), true)
  check('下半年有 7 月标签', blocks[0].weeks.some((w) => w.label === '7月'), true)
}

console.log('=== 今年 1~6 月：只显示上半年 ===')

{
  const today = new Date(2026, 4, 15) // 2026-05-15
  const blocks = buildYearHeatBlocks(2026, {}, today)
  check('只有一块', blocks.length, 1)
  check('块是 1-6 月', blocks[0].key, 'h1')

  const cells = blocks[0].weeks.flatMap((w) => w.cells)
  check('今天之后的日期也显示', cells.some((c) => c.key === '2026-05-16' && c.inBlock), true)
  check('画满整个上半年', cells.some((c) => c.key === '2026-06-30' && c.inBlock), true)
  check('没到的日期是空白格', cells.find((c) => c.key === '2026-06-30').level, 0)
}

console.log('=== 往年：完整两块，按 1-6 / 7-12 排序 ===')

{
  const today = new Date(2026, 10, 30)
  const blocks = buildYearHeatBlocks(2025, {}, today)
  check('两块', blocks.length, 2)
  check('上块是 1-6 月', blocks[0].key, 'h1')
  check('下块是 7-12 月', blocks[1].key, 'h2')

  const cells = blocks.flatMap((b) => b.weeks.flatMap((w) => w.cells))
  check('2025 覆盖到 12-31', cells.some((c) => c.key === '2025-12-31' && c.inBlock), true)
  check('2025 从 01-01 开始', cells.some((c) => c.key === '2025-01-01' && c.inBlock), true)

  const future = buildYearHeatBlocks(2027, {}, today)
  check('未来年份不出块', future, [])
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
  const cells = buildYearHeatBlocks(2026, dayData, today)
    .flatMap((b) => b.weeks.flatMap((w) => w.cells))
  const byKey = Object.fromEntries(cells.filter((c) => c.inBlock).map((c) => [c.key, c]))
  check('低支出 1 档', byKey['2026-01-01'].level, 1)
  check('最高支出 4 档', byKey['2026-01-04'].level, 4)
  check('没记录的日子 0 档', byKey['2026-01-05'].level, 0)
  check('格子带当天笔数', byKey['2026-01-01'].count, 1)
}

/* ------------------------------------------ 6. 账户 / 标签跳统计 */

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

/* ------------------------------------------ 7. 首页概览 */

console.log('=== 首页概览：1.25.7 居中布局 + 紧凑高度 ===')

{
  const home = read('pages/index/index.vue')
  check('今日支出回来了', /ov-top-label">今日支出/.test(home), true)
  check('本月支出仍在', /ov-top-label">本月支出/.test(home), true)
  check('今日收入回来了', /ov-item-label">今日收入/.test(home), true)
  check('本月收入仍在', /ov-item-label">本月收入/.test(home), true)
  check('本月结余仍在', /ov-item-label">本月结余/.test(home), true)
  check('读取 todayExpense', /overview\.todayExpense/.test(home), true)
  check('读取 todayIncome', /overview\.todayIncome/.test(home), true)
  check('上方两项并列', /class="ov-top-divider"/.test(home), true)
  check('上方整体居中', /\.ov-top \{[^}]*justify-content: center/.test(home), true)
  check('下方三项等分', /\.ov-item \{[^}]*flex: 1/.test(home), true)
  check('标签字号不变（24/22）', /\.ov-top-label \{[^}]*font-size: 24rpx/.test(home) && /\.ov-item-label \{[^}]*font-size: 22rpx/.test(home), true)
  check('高度更紧凑', /\.overview-card \{[^}]*padding: 24rpx 32rpx 20rpx/.test(home), true)
  check('上方间距收紧', /\.ov-top \{[^}]*padding-bottom: 16rpx/.test(home), true)
}

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`)
if (fail > 0) process.exit(1)
