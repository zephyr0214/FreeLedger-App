/**
 * 2026-12 交互批次：月历切月、统计跳全部交易、空月近一月、滚动加载、组件默认值
 *
 *   node scripts/test-ux-batch.mjs
 */

import { readFileSync } from 'fs'
import { join, dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import { parseTxnQueryOptions } from '../api/transaction.js'
import { STATS_PANEL_DEFS } from '../utils/statsPanels.js'
import { markStatsTabClick, consumeStatsTabClick } from '../utils/tabEnter.js'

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

/* ------------------------------------------ 1. 月历切月 */

console.log('=== 月历：右上角切月 + 回到本月 ===')

{
  const home = read('pages/index/index.vue')

  check(
    '月历标题带年月',
    /class="section-title">\{\{ calendarTitle \}\}</.test(home),
    true
  )
  check(
    '月历标题后有切月按钮',
    /class="section-title">\{\{ calendarTitle \}\}[\s\S]{0,800}?shiftCalMonth\(-1\)[\s\S]{0,120}?shiftCalMonth\(1\)/.test(home),
    true
  )
  check(
    '不在本月时显示回到本月',
    /class="section-title">\{\{ calendarTitle \}\}[\s\S]{0,500}?v-if="!isCurrentMonth"[\s\S]{0,120}?backToCurrentMonth/.test(home),
    true
  )
  check('复用概览的圆钮样式', /class="ov-month-btns"[\s\S]{0,300}?class="ov-month-btn"/.test(home), true)
  check('复用概览的回到本月样式', /class="ov-month-today"/.test(home), true)
  check('子预算数字两侧空格一致',
    /子预算 \{\{ categoryBudgets\.length \}\} 项/.test(home), true)
}

/* ------------------------------------------ 2. 统计排行跳全部交易 */

console.log('=== 统计排行 → 全部交易（带条件）===')

{
  const stats = read('pages/stats/index.vue')

  check('分类行绑定 goCategoryTxns', /@click="goCategoryTxns\(cat\)"/.test(stats), true)
  check('账户行绑定 goAccountTxns', /@click="goAccountTxns\(acc\)"/.test(stats), true)
  check('平均值分类行绑定 goAverageCategoryTxns', /@click="goAverageCategoryTxns\(c\)"/.test(stats), true)
  check('平均值跳转带分类和收支', /goTxnListWith\(\{ categoryId: c\.id \}, averageStatType\.value\)/.test(stats), true)
  check('打开全部交易页', /\/pages\/txn\/list/.test(stats), true)
  check('分类筛选', /categoryId: cat\.id/.test(stats), true)
  check('账户筛选', /accountId: acc\.id/.test(stats), true)
  check('带收支方向', /goTxnListWith\(\{ categoryId: cat\.id \}, categoryStatType\.value\)/.test(stats), true)
  check('带当前区间', /monthKey=\$\{encodeURIComponent\(r\.monthKey\)\}/.test(stats), true)
  check('跨月带起止日', /startDay=\$\{encodeURIComponent\(r\.startDay\)\}&endDay=/.test(stats), true)
  check('目标区间没数据退近一月', /const cnt = await countTransactions\(probe\)/.test(stats), true)
  check('携带已选标签', /af\.tagIds/.test(stats), true)
  check('账户点击保留已选分类', /af\.categoryIds/.test(stats), true)
  check('分类点击保留已选账户', /af\.accountId/.test(stats), true)
  check('多值参数保留逗号', /k === 'tagIds' \|\| k === 'categoryIds'/.test(stats), true)
  check('不再跳分类详情', /\/pages\/settings\/category-detail\?id=/.test(stats), false)
  check('不再跳账户详情', /\/pages\/account\/detail\?id=/.test(stats), false)
}

console.log('=== 全部交易页支持起止日参数 ===')

{
  const a = parseTxnQueryOptions({ startDay: '2026-01-15', endDay: '2026-02-20' })
  check('解析 startDay', a.startDay, '2026-01-15')
  check('解析 endDay', a.endDay, '2026-02-20')

  const bad = parseTxnQueryOptions({ startDay: '2026-02-30', endDay: 'x' })
  check('非法日期不生效', [bad.startDay, bad.endDay], ['', ''])

  const list = read('pages/txn/list.vue')
  check('列表应用自定义起止日', /q\.startDay && q\.endDay/.test(list), true)
  check('切到自定义模式', /dateMode\.value = 'custom'/.test(list), true)
}

/* ------------------------------------------ 2b. tabBar 进入才重置 */

console.log('=== 只有 tabBar 进入统计页才重置 ===')

{
  check('未标记时不重置', consumeStatsTabClick(), false)
  markStatsTabClick()
  check('tabBar 点击后消费为真', consumeStatsTabClick(), true)
  check('标记只消费一次', consumeStatsTabClick(), false)

  const bar = read('components/AppTabBar.vue')
  check('AppTabBar 点击统计时打标记', /if \(item\.name === 'stats'\) markStatsTabClick\(\)/.test(bar), true)
  const stats = read('pages/stats/index.vue')
  check('统计页消费标记', /consumeStatsTabClick\(\)/.test(stats), true)
  check('返回时保留筛选', /&& fromTabClick\)/.test(stats), true)
}

/* ------------------------------------------ 2b2. 主页面头部压缩 */

console.log('=== 四个主页面头部：删日期、缩头像、降高度 ===')

{
  const header = read('components/AppHeader.vue')
  const home = read('pages/index/index.vue')
  check('不再渲染日期 / 星期', /date-line|weekdayLabel/.test(header), false)
  check('头部高度 72rpx', /\.header-inner \{[^}]*height:\s*72rpx/.test(header), true)
  check('头像 56rpx', /avatar-placeholder \{[^}]*width:\s*56rpx[\s\S]{0,60}?height:\s*56rpx/.test(header), true)
  check('wd-avatar 也缩到 56rpx', /size="56rpx"/.test(header), true)
  check('首页不再传 show-date', /show-date/.test(home), false)
}

/* ------------------------------------------ 2c. 日期面板侧滑收起 */
console.log('=== 自定义日期面板 / 预设下拉可侧滑收起 ===')

{
  const dfb = read('components/DateFilterBar.vue')
  check('区间日历打开时登记弹层', /pushLayer\([\s\S]{0,400}?'dateRangeCalendar'/.test(dfb), true)
  check('日历 open 事件登记', /@open="onCalendarOpen"/.test(dfb), true)
  check('日历 cancel 事件摘掉', /@cancel="onCalendarCancel"/.test(dfb), true)
  check('确定时也摘掉', /function onRangeConfirm[\s\S]{0,120}?unregisterCalendarLayer\(\)/.test(dfb), true)
  check('预设下拉也登记', /'datePreset'/.test(dfb), true)
  check('卸载时清理', /onUnmounted\(\(\) => \{[\s\S]{0,120}?unregisterCalendarLayer\(\)/.test(dfb), true)

  /*
   * ★ 记账面板的日期 / 时间弹层同样要登记 ★
   *   它们是 wd-calendar / wd-datetime-picker 的内部弹层，
   *   不登记的话侧滑返回会把整个记账面板收掉，日期弹层跟着消失。
   */
  const panel = read('components/TxnPanel.vue')
  check('记账面板日历 open 时登记', /@open="onCalendarOpen"/.test(panel), true)
  check('记账面板日历 cancel 时摘掉', /@cancel="onCalendarCancel"/.test(panel), true)
  check('记账面板日历有独立 key', /'txnCalendar'/.test(panel), true)
  check('记账面板时间 open 时登记', /@open="onTimePickerOpen"/.test(panel), true)
  check('记账面板时间 cancel 时摘掉', /@cancel="onTimePickerCancel"/.test(panel), true)
  check('记账面板时间有独立 key', /'txnTimePicker'/.test(panel), true)
  check('返回键优先调用日历 close()', /calendarRef\.value\.close\(\)/.test(panel), true)
  check('返回键优先调用时间 close()', /timePickerRef\.value\.close\(\)/.test(panel), true)
}

/* ------------------------------------------ 3. 本月没数据 → 近一月 */console.log('=== 本月无数据默认近一月 ===')

{
  const stats = read('pages/stats/index.vue')
  const list = read('pages/txn/list.vue')

  for (const [name, src] of [['统计页', stats], ['全部交易页', list]]) {
    check(`${name}有近一月回退`, /applyEmptyMonthFallback/.test(src), true)
    check(`${name}检查本月数据`, /countTransactions\(\{ monthKey: toMonthKey\(\) \}\)/.test(src), true)
  }
  check('统计页首次进入就应用回退', /if \(!hadPending\) await applyEmptyMonthFallback\(\)/.test(stats), true)
  check('统计页 onShow 回到本月后也应用回退', /await applyEmptyMonthFallback\(\)/.test(stats), true)
  check('列表页正常进入时应用回退', /await applyEmptyMonthFallback\(\)/.test(list), true)
  check('列表深链不被回退覆盖', /Object\.keys\(urlOptions\.value\)\.length > 0/.test(list), true)
}

/* ------------------------------------------ 4. 滚动自动加载 */

console.log('=== 全部交易：滚动到底自动加载 ===')

{
  const list = read('pages/txn/list.vue')
  check('scroll-view 监听 scrolltolower', /@scrolltolower="onScrollToLower"/.test(list), true)
  check('提前 300rpx 触发', /:lower-threshold="300"/.test(list), true)
  check('自动调用 loadMore', /function onScrollToLower\(\)[\s\S]{0,160}?loadMore\(\)/.test(list), true)
  check('去掉手动加载按钮', /<HeaderAction[\s\S]{0,120}加载更多/.test(list), false)
  check('不再引入 HeaderAction', /import HeaderAction/.test(list), false)
}

/* ------------------------------------------ 5. 组件管理默认显示 */

console.log('=== 组件管理：默认显示配置 ===')

{
  const page = read('pages/settings/stats-panels.vue')
  check('有默认层级配置', /config-label">默认层级/.test(page), true)
  check('有默认视图配置', /config-label">默认视图/.test(page), true)
  check('有默认收支配置', /config-label">默认收支/.test(page), true)
  check('写入 statsPanels.defaults', /setPanelDefaults/.test(page), true)

  const stats = read('pages/stats/index.vue')
  check('统计页应用默认值', /function applyPanelDefaults/.test(stats), true)
  check('首次进入应用', /applyPanelDefaults\(\)/.test(stats), true)
  check('默认值变化时重应用', /if \(defaultsChanged\) applyPanelDefaults\(\)/.test(stats), true)

  const keys = STATS_PANEL_DEFS.filter((d) => Array.isArray(d.defaults)).map((d) => d.key)
  check('可配置默认值的面板', keys, ['category', 'account', 'comparison', 'mom', 'average'])
  check('分类支持层级+收支', STATS_PANEL_DEFS.find((d) => d.key === 'category').defaults, ['level', 'type'])
  check('账户支持视图+收支', STATS_PANEL_DEFS.find((d) => d.key === 'account').defaults, ['view', 'type'])
}

console.log('=== 全局卡片材质：不误伤详情页日期分组头 ===')

{
  const app = read('App.vue')
  check('全局 group-list 只在 .group 容器内增强', /body \.app-page \.group > \.group-list/.test(app), true)
  check('没有裸 .group-list 全局卡片规则', /body \.app-page \.group-list\b/.test(app), false)
  check(
    'RecentTxnList 的日期头外层不套卡片底',
    /\.group-list\s*\{[^}]*background-color/.test(read('components/RecentTxnList.vue')),
    false
  )
}

console.log('=== 头像不反色 / 查看全部有阴影 ===')

{
  const app = read('App.vue')
  check(
    '头像图片显式清掉滤镜',
    /\.avatar-img,[\s\S]{0,120}?filter: none !important/.test(app),
    true
  )
  check('头像图片禁止系统强制颜色调整', /forced-color-adjust: none/.test(app), true)
  check(
    '深色模式头像容器声明 color-scheme: dark（阻止 WebView 自动反色）',
    /\.wot-theme-dark \.wd-avatar[\s\S]{0,200}?color-scheme: dark/.test(app),
    true
  )

  const header = read('components/AppHeader.vue')
  check('头部头像固定浅色底，不跟深色主题变暗', /bg-color="#F2F3F5"/.test(header), true)

  const mine = read('pages/mine/index.vue')
  check('我的页头像图片有固定浅色底', /\.avatar-img \{[^}]*background-color: #f2f3f5/.test(mine), true)
  check('我的页深色模式不再改头像外圈', /\.wot-theme-dark \.profile-avatar/.test(mine), false)

  const home = read('pages/index/index.vue')
  check('「查看全部」胶囊有阴影', /\.section-more \{[^}]*box-shadow/.test(home), true)
}

console.log('=== 更新日志折叠 / 深色 tab 图标色差 ===')

{
  const log = read('pages/settings/changelog.vue')
  check('默认只展开当前版本', /expandedMap\[rel\.version\] = i === 0/.test(log), true)
  check('版本头部整行可点', /class="rel-head" @click="toggleRelease\(rel\.version\)"/.test(log), true)
  check('头部右侧有展开箭头', /class="rel-expand"/.test(log) && /name="chevronDown"/.test(log), true)
  check('展开状态控制内容显隐', /v-if="isExpanded\(rel\.version\)"/.test(log), true)
  check('箭头展开时旋转', /\.rel-expand\.open[\s\S]{0,120}?rotate\(180deg\)/.test(log), true)

  const tabbar = read('components/AppTabBar.vue')
  check(
    '深色 tab 图标声明 color-scheme: dark（消除自动反色色差）',
    /\.wot-theme-dark \.tab-icon[\s\S]{0,160}?color-scheme: dark/.test(tabbar),
    true
  )
  check('底栏 pill 收窄到 500rpx', /\.tabbar \{[^}]*width: 500rpx/.test(tabbar), true)
  check(
    '滑块位置与宽度同步按 500rpx 计算',
    (tabbar.match(/\(\(500rpx - 20rpx\) \/ 4\)/g) || []).length >= 2,
    true
  )
}

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`)
if (fail > 0) process.exit(1)
