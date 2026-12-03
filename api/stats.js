/**
 * 统计服务
 *
 * 所有查询遵循两条原则：
 *   1. 一次查询聚合完，不在 JS 里循环查询
 *   2. 二级分类向上归并到一级分类，避免统计口径碎片化
 *   3. transfer 不计入任何收支统计（它是账户间移动，不是消费）
 *
 * 两种统计口径并存：
 *   1. 按月（历史接口，行为保持不变）
 *      getOverview(monthKey) / getCategoryStats(monthKey) / getBudgetUsage(monthKey) ...
 *   2. 按区间（统计页三级选择器用）
 *      getOverviewRange(range) / getCategoryStatsRange(range) / getBudgetUsageRange(range) ...
 *      区间对象 = { startDay, endDay, monthKey }，空串表示「不限」。
 *
 * 两套口径共用同一段 SQL 主体，区别只在 where 片段：
 *   - 按月   → t.month_key = ?
 *   - 按区间 → t.occurred_day >= ? / t.occurred_day <= ?
 *   （区间恰好是整月时仍走 month_key，与单月口径逐条一致）
 */

import { query, queryOne } from './db/index.js'
/*
 * 交易筛选条件复用交易列表的 buildFilterWhere
 *
 * ★ 为什么统计层不自己再写一份 ★
 *   「账户筛选是否包含转入账户」「标签多选是 OR 还是 AND」
 *   「一级分类要不要展开」这些语义，全部交易页已经定义过一次。
 *   统计页的「更多筛选」必须和列表口径完全一致，否则同一个筛选
 *   在列表里有 20 笔、统计页只算 18 笔。
 */
import { buildFilterWhere } from './transaction.js'
import { monthRange, toMonthKey, toDayKey, monthProgress, shiftMonth, shiftDay, parseDayKey, monthSpan, TREND_DAY_MAX_MONTHS } from '../utils/date.js'
/*
 * 同比 / 环比窗口的换算统一收在 utils/compareRange.js
 *
 * ★ 为什么不在本文件里算 ★
 *   「本月到现在 → 上月同期」「单日 → 昨天」「去年同期」有月末夹取、
 *   闰年、跨年、整年、超长自定义区间五六个分支，是纯日期算术，
 *   和 SQL 一点关系都没有。抽成纯函数后可以拿固定日期把每个分支钉死
 *   （scripts/test-compare-range.mjs），页面文案也能复用同一份 label 生成逻辑。
 */
import { buildCompareRange, changePercent } from '../utils/compareRange.js'
import { ACCOUNT_TYPES } from './account.js'
import { listTags } from './tag.js'
// 结转口径只定义在 api/budget.js 一处，统计层复用同一个纯函数 ——
// 两边各写一遍算法，迟早会出现「预算页说到这月还剩 100、详情页说 90」。

/* ============================================================ 区间基础 */

/**
 * 归一化区间对象。空串统一表示「不限」。
 * @param {{startDay?:string,endDay?:string,monthKey?:string}} range
 */
function normalizeRange(range) {
  const r = range || {}
  return {
    startDay: r.startDay ? String(r.startDay) : '',
    endDay: r.endDay ? String(r.endDay) : '',
    monthKey: r.monthKey ? String(r.monthKey) : '',
    /*
     * 「更多筛选」字段
     *
     * 这些字段不是日期区间的一部分，但统计页把它们并进 range 传进来，
     * 统一透传给 buildFilterWhere。空值保持空，避免把 undefined 拼进 SQL。
     */
    type: r.type && r.type !== 'all' ? String(r.type) : '',
    accountId: r.accountId ? String(r.accountId) : '',
    categoryIds: Array.isArray(r.categoryIds)
      ? r.categoryIds.filter(Boolean)
      : (r.categoryIds ? String(r.categoryIds) : ''),
    tagIds: Array.isArray(r.tagIds)
      ? r.tagIds.filter(Boolean)
      : (r.tagIds ? String(r.tagIds) : ''),
    cycleId: r.cycleId ? String(r.cycleId) : '',
    keyword: r.keyword ? String(r.keyword) : '',
    minCents: r.minCents !== undefined && r.minCents !== null ? Number(r.minCents) : undefined,
    maxCents: r.maxCents !== undefined && r.maxCents !== null ? Number(r.maxCents) : undefined
  }
}

/**
 * 补全区间的具体起止日。
 * 只给了 monthKey 时，补成该月第一天与最后一天。
 */
function expandRange(range) {
  const r = normalizeRange(range)
  let startDay = r.startDay
  let endDay = r.endDay
  if (r.monthKey && (!startDay || !endDay)) {
    const y = Number(r.monthKey.split('-')[0]) || 0
    const m = Number(r.monthKey.split('-')[1]) || 0
    const last = y && m ? new Date(y, m, 0).getDate() : 0
    if (!startDay) startDay = `${r.monthKey}-01`
    if (!endDay) endDay = last ? `${r.monthKey}-${String(last).padStart(2, '0')}` : r.monthKey
  }
  return { startDay, endDay, monthKey: r.monthKey }
}

/** 区间是否完整覆盖某个自然月 */
function isWholeMonth(monthKey, startDay, endDay) {
  if (!monthKey || !startDay || !endDay) return false
  const y = Number(monthKey.split('-')[0]) || 0
  const m = Number(monthKey.split('-')[1]) || 0
  if (!y || !m) return false
  const last = new Date(y, m, 0).getDate()
  return startDay === `${monthKey}-01` && endDay === `${monthKey}-${String(last).padStart(2, '0')}`
}

/** 区间是否恰好是某个自然年（1/1 ~ 12/31） */
function isWholeYear(startDay, endDay) {
  if (!startDay || !endDay) return false
  if (!startDay.endsWith('-01-01') || !endDay.endsWith('-12-31')) return false
  return startDay.slice(0, 4) === endDay.slice(0, 4)
}

/**
 * 区间形态：
 *   all    全部（不限时间）
 *   year   整年
 *   month  整月
 *   day    单日
 *   custom 其它自定义区间
 */
function classifyRange(e) {
  if (!e.startDay && !e.endDay) return 'all'
  if (e.startDay && e.endDay && e.startDay === e.endDay) return 'day'
  if (e.monthKey && isWholeMonth(e.monthKey, e.startDay, e.endDay)) return 'month'
  if (!e.monthKey && isWholeYear(e.startDay, e.endDay)) return 'year'
  return 'custom'
}

/**
 * 区间 -> SQL 过滤片段（别名固定为 t）。
 * 返回 { where: 't.occurred_day >= ? AND t.occurred_day <= ?', params: [...] }
 */
function rangeScope(range) {
  const r = normalizeRange(range)
  /*
   * 直接复用 buildFilterWhere：
   *   它已经处理了日期区间、类型、账户（含转入）、分类多选、
   *   标签多选、周期、关键词、金额区间，并且同时接受字符串/数组。
   *
   * 唯一的区别是本文件各查询的 FROM 里已经写了 t.deleted_at IS NULL，
   * 所以把那条公共条件摘掉，避免重复。
   */
  const built = buildFilterWhere(r)
  const where = built.where.filter((w) => w !== 't.deleted_at IS NULL')
  return { where: where.join(' AND '), params: built.params }
}

/** 按月 -> SQL 过滤片段 */
function monthScope(monthKey) {
  return { where: 't.month_key = ?', params: [monthKey || toMonthKey()] }
}

/** 把过滤片段拼到基础 where 后面 */
function withScope(base, scope) {
  return base + (scope && scope.where ? ` AND ${scope.where}` : '')
}

/**
 * 「不计入收支」的 SQL 片段（v19）
 *
 * ★ 为什么所有收支统计都要带它 ★
 *   借入 / 借出 / 借款归还 / 借款收回是资金往来，不是消费也不是收入：
 *   借给姐姐 500，我的「本月支出」不该多 500；姐姐还我 500，
 *   我也没赚 500。少了这个条件，统计页的分类占比、趋势、日均
 *   全部会被借款流水带偏，而这笔钱在账户页的余额里是对的。
 *
 * ★ 为什么用 COALESCE 而不是直接 = 0 ★
 *   v19 之前建的库在迁移跑完前可能有 NULL（理论上不会，ALTER 时
 *   已经 DEFAULT 0 回填了，但导入的老备份 JSON 里可能缺这一列），
 *   用 COALESCE 兜一下，宁可多算不漏算。
 */
const NOT_EXCLUDED_STATS = 'COALESCE(t.exclude_from_stats, 0) = 0'

/** 两个 YYYY-MM-DD 之间相差的自然天数（含首尾） */
function dayDiffInclusive(a, b) {
  const da = parseDayKey(a)
  const db = parseDayKey(b)
  return Math.round((db.getTime() - da.getTime()) / 86400000) + 1
}

/** 闰年判断 */
function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

/** 某年某月 -> 'YYYY-MM' 列表 */
function monthListOfYear(year) {
  const out = []
  for (let m = 1; m <= 12; m++) out.push(`${year}-${String(m).padStart(2, '0')}`)
  return out
}

/** 从 startMonth 到 endMonth（含）的 'YYYY-MM' 列表 */
function monthRangeList(startMonth, endMonth) {
  const out = []
  if (!startMonth || !endMonth || startMonth > endMonth) return out
  let y = Number(startMonth.split('-')[0]) || 0
  let m = Number(startMonth.split('-')[1]) || 0
  const ey = Number(endMonth.split('-')[0]) || 0
  const em = Number(endMonth.split('-')[1]) || 0
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`)
    m++
    if (m > 12) { m = 1; y++ }
  }
  return out
}

/** 区间的展示文案，格式与 utils/date.js 的 selectionLabel 对齐 */
function rangeLabel(range) {
  const e = expandRange(range)
  if (!e.startDay && !e.endDay) return '全部年'
  if (e.startDay && e.startDay === e.endDay) {
    const p = e.startDay.split('-')
    return `${p[0]}年${Number(p[1])}月${Number(p[2])}日`
  }
  if (e.monthKey) {
    const p = e.monthKey.split('-')
    return `${p[0]}年${Number(p[1])}月`
  }
  if (isWholeYear(e.startDay, e.endDay)) return `${e.startDay.slice(0, 4)}年`
  return `${e.startDay} ~ ${e.endDay}`
}

/* ------------------------------------------------------------ 总览卡片 */

/**
 * 最近 N 天各分类的使用次数（用于分类排序）。
 *
 * 统计的是「用了多少次」而不是「花了多少钱」——
 * 高频但便宜的分类（如早餐）也该排在前面。
 * 只统计支出和收入，转账不涉及分类。
 *
 * @param {number} days 回溯天数
 * @returns {Promise<Object>} { categoryId: count }
 */
export async function getCategoryUsageCounts(days = 30) {
  const from = shiftDay(toDayKey(), -(days - 1))
  const rows = await query(
    `SELECT category_id AS id, COUNT(*) AS c
     FROM txn
     WHERE deleted_at IS NULL
       AND COALESCE(exclude_from_stats, 0) = 0
       AND category_id IS NOT NULL
       AND occurred_day >= ?
     GROUP BY category_id`,
    [from]
  )
  const map = {}
  for (const r of rows) {
    map[r.id] = Number(r.c) || 0
  }
  return map
}

/**
 * 各分类的历史总笔数（用于分类选择面板排序）
 *
 * ★ 和 getCategoryUsageCounts 的区别 ★
 *   那个是「最近 N 天」的使用次数，服务于首页/记账面板的常用分类排序；
 *   这里是用户要求的「按笔数排列」：不限定时间、不排除不计收支流水，
 *   一笔账只要还活着就计入它所属的分类。
 *   一级分类的笔数由调用方把「自身 + 子类」加总（见 utils/categorySort.js）。
 *
 * @returns {Promise<Object>} { categoryId: count }
 */
export async function getCategoryTxnCounts() {
  const rows = await query(
    `SELECT category_id AS id, COUNT(*) AS c
     FROM txn
     WHERE deleted_at IS NULL
       AND category_id IS NOT NULL
     GROUP BY category_id`
  )
  const map = {}
  for (const r of rows) {
    map[r.id] = Number(r.c) || 0
  }
  return map
}

/**
 * 总览聚合（区间版与按月版共用主体）。
 * count 为区间内全部交易笔数（含 transfer）；expense/income 不计 transfer。
 */
async function overviewByScope(scope) {
  const row = await queryOne(
    `SELECT COALESCE(SUM(CASE WHEN t.type='expense' THEN t.amount_cents ELSE 0 END),0) AS exp,
            COALESCE(SUM(CASE WHEN t.type='income'  THEN t.amount_cents ELSE 0 END),0) AS inc,
            COUNT(*) AS cnt
     FROM txn t
     WHERE t.deleted_at IS NULL AND ${NOT_EXCLUDED_STATS}${withScope('', scope)}`,
    scope.params
  )
  const expense = Number(row ? row.exp : 0)
  const income = Number(row ? row.inc : 0)
  return { expense, income, balance: income - expense, count: Number(row ? row.cnt : 0) }
}

/** 今日收支（与区间无关，始终按今天算） */
async function todayTotals() {
  const today = toDayKey()
  const row = await queryOne(
    `SELECT COALESCE(SUM(CASE WHEN type='expense' AND occurred_day=? THEN amount_cents ELSE 0 END),0) AS exp,
            COALESCE(SUM(CASE WHEN type='income'  AND occurred_day=? THEN amount_cents ELSE 0 END),0) AS inc
     FROM txn WHERE deleted_at IS NULL AND COALESCE(exclude_from_stats, 0) = 0`,
    [today, today]
  )
  return {
    todayExpense: Number(row ? row.exp : 0),
    todayIncome: Number(row ? row.inc : 0)
  }
}

/** 首页/统计页核心数字：本月支出、收入、结余、今日支出 */
export async function getOverview(monthKey) {
  const mk = monthKey || toMonthKey()
  const agg = await overviewByScope(monthScope(mk))
  const today = await todayTotals()

  return {
    monthKey: mk,
    monthExpense: agg.expense,
    monthIncome: agg.income,
    monthBalance: agg.balance,
    todayExpense: today.todayExpense,
    todayIncome: today.todayIncome
  }
}

/**
 * 按任意日期区间的总览。
 * @param {{startDay?:string,endDay?:string,monthKey?:string}} range 空串 = 不限
 * @returns {Promise<{expense:number,income:number,balance:number,count:number,todayExpense:number,todayIncome:number}>}
 */
export async function getOverviewRange(range) {
  const agg = await overviewByScope(rangeScope(range))
  const today = await todayTotals()
  return {
    expense: agg.expense,
    income: agg.income,
    balance: agg.balance,
    count: agg.count,
    todayExpense: today.todayExpense,
    todayIncome: today.todayIncome
  }
}

/** 与上月对比（用于趋势提示与 AI 洞察） */
export async function getMonthComparison(monthKey) {
  const mk = monthKey || toMonthKey()
  const prev = shiftMonth(mk, -1)

  const row = await queryOne(
    `SELECT
       COALESCE(SUM(CASE WHEN type='expense' AND month_key=? THEN amount_cents ELSE 0 END),0) AS cur_exp,
       COALESCE(SUM(CASE WHEN type='income'  AND month_key=? THEN amount_cents ELSE 0 END),0) AS cur_inc,
       COALESCE(SUM(CASE WHEN type='expense' AND month_key=? THEN amount_cents ELSE 0 END),0) AS prev_exp,
       COALESCE(SUM(CASE WHEN type='income'  AND month_key=? THEN amount_cents ELSE 0 END),0) AS prev_inc
     FROM txn WHERE deleted_at IS NULL AND COALESCE(exclude_from_stats, 0) = 0`,
    [mk, mk, prev, prev]
  )

  const curExp = Number(row ? row.cur_exp : 0)
  const prevExp = Number(row ? row.prev_exp : 0)
  const curInc = Number(row ? row.cur_inc : 0)
  const prevInc = Number(row ? row.prev_inc : 0)

  const pct = (cur, prevVal) => {
    if (prevVal === 0) return cur === 0 ? 0 : null
    return Math.round(((cur - prevVal) / prevVal) * 1000) / 10
  }

  return {
    curExp, prevExp, curInc, prevInc,
    expenseChangePct: pct(curExp, prevExp),
    incomeChangePct: pct(curInc, prevInc),
    expenseDiff: curExp - prevExp,
    incomeDiff: curInc - prevInc
  }
}

/* ------------------------------------------------------------ 分类统计 */

/** 分类聚合主体（区间版与按月版共用） */
async function categoryStatsByScope(scope, type) {
  const rows = await query(
    `SELECT COALESCE(c.parent_id, c.id) AS root_id,
            SUM(CASE WHEN COALESCE(t.exclude_from_stats, 0) = 0
                     THEN t.amount_cents ELSE 0 END) AS amt,
            COUNT(*) AS cnt
     FROM txn t
     LEFT JOIN category c ON c.id = t.category_id
     WHERE t.deleted_at IS NULL AND t.type = ?${withScope('', scope)}
     GROUP BY root_id
     ORDER BY amt DESC`,
    [type].concat(scope.params)
  )

  /*
   * 只保留有「计入收支」金额的分类：
   * 借出/借入等分类的金额为 0，但仍会因 COUNT(*) 出现一行；
   * 统计页是金额排行，0 元分类不该占一行。
   * 保留下来的分类，count 已经包含该分类下所有流水（含不计收支）。
   */
  const shown = rows.filter((r) => (Number(r.amt) || 0) > 0)
  if (shown.length === 0) return []

  // 取一级分类名称与图标
  const ids = shown.map((r) => r.root_id).filter(Boolean)
  let cats = []
  if (ids.length > 0) {
    cats = await query(
      `SELECT id, name, icon, color FROM category WHERE id IN (${ids.map(() => '?').join(',')})`,
      ids
    )
  }
  const catMap = {}
  cats.forEach((c) => { catMap[c.id] = c })

  return shown.map((r) => {
    const meta = catMap[r.root_id] || {}
    return {
      // ★ 分类被删除后，交易的 category_id 变成 NULL，
      //   COALESCE 之后 root_id 也是 NULL —— 给个非空 id 给列表 key 用。
      id: r.root_id || 'none',
      name: meta.name || '未分类',
      icon: meta.icon || 'more',
      color: meta.color || '#969799',
      amount: Number(r.amt) || 0,
      count: Number(r.cnt) || 0
    }
  })
}

/**
 * 按一级分类聚合支出/收入
 * @param {string} monthKey
 * @param {'expense'|'income'} type
 * @param {object} range 可选 { startDay, endDay } 自定义区间
 */
export async function getCategoryStats(monthKey, type = 'expense', range = null) {
  // 按月版的 where 拼法保持原样（含只给 endDay 时仍按月过滤的老行为）
  const where = []
  const params = []
  if (range && range.startDay) {
    where.push('t.occurred_day >= ?')
    params.push(range.startDay)
  } else {
    where.push('t.month_key = ?')
    params.push(monthKey || toMonthKey())
  }
  if (range && range.endDay) {
    where.push('t.occurred_day <= ?')
    params.push(range.endDay)
  }
  return categoryStatsByScope({ where: where.join(' AND '), params }, type)
}

/**
 * 按任意日期区间的分类统计（结构与 getCategoryStats 相同）
 * @param {{startDay?:string,endDay?:string,monthKey?:string}} range
 * @param {'expense'|'income'} type
 */
export async function getCategoryStatsRange(range, type = 'expense') {
  return categoryStatsByScope(rangeScope(range), type)
}

/**
 * 二级分类统计（按任意日期区间）
 *
 * 统计页的「分类统计」要展示**二级分类**（午餐、外卖、房租…），
 * 而不是一级分类（餐饮、居住…）——
 * 一级是统计口径，二级才是用户实际记的东西。
 *
 * 没有二级分类的交易归到它自己的一级分类下
 * （用 COALESCE 保证不会漏掉）。
 *
 * ★ 二级分类的配色 ★
 *   种子里二级分类继承父级颜色（分类管理页显示的是父级色），
 *   但统计页的饼图要按二级分块 —— 全用父级色就分不开了。
 *   这里**不用父级色**，而是从一个高区分度的调色板里按序取色：
 *   每一块的颜色都不同，饼图上一眼能分清。
 *   （之前用「父级色按序号变深浅」，同色系的深浅太接近，
 *    看上去跟没区分一样。）
 *
 * @param {{startDay?:string,endDay?:string,monthKey?:string}} range
 * @param {'expense'|'income'} type
 * @returns {Promise<Array<{id:string,name:string,icon:string,color:string,
 *   parentName:string,amount:number,count:number}>>}
 */
export async function getSubCategoryStatsRange(range, type = 'expense') {
  const scope = rangeScope(range)
  const rows = await query(
    `SELECT t.category_id AS id,
            c.name, c.icon, c.color,
            c.parent_id AS parent_id,
            COALESCE(p.name, '未分类') AS parent_name,
            COALESCE(p.color, c.color) AS parent_color,
            SUM(CASE WHEN COALESCE(t.exclude_from_stats, 0) = 0
                     THEN t.amount_cents ELSE 0 END) AS amt,
            COUNT(*) AS cnt
     FROM txn t
     LEFT JOIN category c ON c.id = t.category_id
     LEFT JOIN category p ON p.id = c.parent_id
     WHERE t.deleted_at IS NULL AND t.type = ?${withScope('', scope)}
     GROUP BY t.category_id
     ORDER BY amt DESC`,
    [type].concat(scope.params)
  )

  // 只展示有金额的分类；count 含该分类下全部流水
  return rows.filter((r) => (Number(r.amt) || 0) > 0).map((r, i) => ({
    // ★ 分类被删除后，交易的 category_id 变成 NULL ★
    //   给个非空 id 给列表的 v-for key 用，名字显示「未分类」。
    id: r.id || 'none',
    name: r.name || '未分类',
    icon: r.icon || 'more',
    color: PIE_PALETTE[i % PIE_PALETTE.length],
    parentName: r.parent_name || '未分类',
    amount: Number(r.amt) || 0,
    count: Number(r.cnt) || 0
  }))
}

/**
 * 饼图调色板
 *
 * ★ 每两种颜色都要差得开 ★
 *   相邻两块如果只是「同一个色相的不同深浅」，
 *   肉眼几乎分不开，饼图就白画了。
 *   这组是 Material 500 色阶里挑出来的 10 个**色相分散**的颜色，
 *   任意两块之间的 RGB 距离都 >= 77，一眼能分出边界。
 *
 *   （之前那版混进了深绿/绿、深蓝/蓝、浅橙/粉、洋红/粉这些近似色，
 *    看上去「颜色没区分」就是这个原因。）
 */
export const PIE_PALETTE = [
  '#1E88E5', // 蓝
  '#FB8C00', // 橙
  '#43A047', // 绿
  '#E53935', // 红
  '#8E24AA', // 紫
  '#F06292', // 粉
  '#6D4C41', // 棕
  '#9E9D24', // 黄绿
  '#26A69A', // 青
  '#5C6BC0'  // 靛
]

/** 二级分类明细（点开一级分类时用） */
export async function getSubCategoryStats(parentId, monthKey, type = 'expense') {
  const rows = await query(
    `SELECT t.category_id AS id, c.name, c.icon, c.color,
            SUM(CASE WHEN COALESCE(t.exclude_from_stats, 0) = 0
                     THEN t.amount_cents ELSE 0 END) AS amt,
            COUNT(*) AS cnt
     FROM txn t
     LEFT JOIN category c ON c.id = t.category_id
     WHERE t.deleted_at IS NULL AND t.type = ? AND t.month_key = ?
       AND (t.category_id = ? OR c.parent_id = ?)
     GROUP BY t.category_id
     ORDER BY amt DESC`,
    [type, monthKey || toMonthKey(), parentId, parentId]
  )
  return rows.filter((r) => (Number(r.amt) || 0) > 0).map((r) => ({
    id: r.id,
    name: r.name || '未分类',
    icon: r.icon || 'more',
    color: r.color || '#969799',
    amount: Number(r.amt) || 0,
    count: Number(r.cnt) || 0
  }))
}

/* ------------------------------------------------------------ 账户统计 */

/** 账户聚合主体 */
async function accountStatsByScope(scope, type) {
  const rows = await query(
    `SELECT t.account_id AS id, a.name, a.icon, a.color, a.type AS account_type,
            SUM(CASE WHEN COALESCE(t.exclude_from_stats, 0) = 0
                     THEN t.amount_cents ELSE 0 END) AS amt,
            COUNT(*) AS cnt
     FROM txn t
     LEFT JOIN account a ON a.id = t.account_id
     WHERE t.deleted_at IS NULL AND t.type = ?${withScope('', scope)}
     GROUP BY t.account_id
     ORDER BY amt DESC`,
    [type].concat(scope.params)
  )
  return rows.filter((r) => (Number(r.amt) || 0) > 0).map((r) => ({
    // ★ 账户被删除后，交易的 account_id 变成空字符串 ★
    //   这里给个非空的 id（列表的 v-for key 用），
    //   名字显示「无账户」，和用户删除账户后的预期一致。
    id: r.id || 'none',
    name: r.id ? (r.name || '已删除账户') : '无账户',
    icon: r.icon || 'wallet',
    color: r.color || '#1989FA',
    accountType: r.account_type,
    amount: Number(r.amt) || 0,
    count: Number(r.cnt) || 0
  }))
}

/** 各账户支出/收入汇总 */
export async function getAccountStats(monthKey, type = 'expense') {
  return accountStatsByScope(monthScope(monthKey), type)
}

/**
 * 按任意日期区间的账户统计（结构与 getAccountStats 相同）
 * @param {{startDay?:string,endDay?:string,monthKey?:string}} range
 * @param {'expense'|'income'} type
 */
export async function getAccountStatsRange(range, type = 'expense') {
  return accountStatsByScope(rangeScope(range), type)
}

/**
 * 按**账户类别**（网络支付/信用卡/储蓄卡/现金/充值卡）统计
 *
 * 账户统计饼图要分两层：
 *   - 按具体账户分（每个账户一块）
 *   - 按账户类别分（网络支付一块、信用卡一块…）
 *
 * @param {{startDay?:string,endDay?:string,monthKey?:string}} range
 * @param {'expense'|'income'} type
 * @returns {Promise<Array<{key:string,name:string,icon:string,color:string,amount:number,count:number}>>}
 */
export async function getAccountTypeStatsRange(range, type = 'expense') {
  const scope = rangeScope(range)
  const rows = await query(
    `SELECT COALESCE(a.type, 'other') AS account_type,
            SUM(CASE WHEN COALESCE(t.exclude_from_stats, 0) = 0
                     THEN t.amount_cents ELSE 0 END) AS amt,
            COUNT(*) AS cnt
     FROM txn t
     LEFT JOIN account a ON a.id = t.account_id
     WHERE t.deleted_at IS NULL AND t.type = ?${withScope('', scope)}
     GROUP BY COALESCE(a.type, 'other')
     ORDER BY amt DESC`,
    [type].concat(scope.params)
  )

  // 按 ACCOUNT_TYPES 的顺序输出，颜色用类型自己的颜色
  const order = ACCOUNT_TYPES.map((t) => t.key)
  const rowMap = {}
  for (const r of rows) {
    // 只有「不计收支」流水的账户类别金额为 0，不占饼图一块；count 仍含全部
    if ((Number(r.amt) || 0) <= 0) continue
    rowMap[r.account_type || 'other'] = r
  }

  const out = ACCOUNT_TYPES
    .filter((t) => rowMap[t.key])
    .map((t) => ({
      key: t.key,
      name: t.name,
      icon: t.icon,
      color: ACCOUNT_TYPE_COLORS[t.key] || '#1989FA',
      amount: Number(rowMap[t.key].amt) || 0,
      count: Number(rowMap[t.key].cnt) || 0
    }))

  // ★ 「无账户」也要显示出来 ★
  //   账户被删除后，它名下的交易变成「无账户」（account_id = ''）。
  //   这些金额如果不单独列一块，环形图上的合计会比实际支出少一块 ——
  //   表现为「支出总额和图表对不上」。
  if (rowMap['other']) {
    out.push({
      key: 'other',
      name: '无账户',
      icon: 'wallet',
      color: ACCOUNT_TYPE_COLORS.other || '#969799',
      amount: Number(rowMap['other'].amt) || 0,
      count: Number(rowMap['other'].cnt) || 0
    })
  }

  return out
}

/**
 * 账户类别配色（饼图用）
 * 取自 PIE_PALETTE 的前几个色位，和分类统计的饼图是同一套视觉语言。
 *
 * ★ 欠钱的两个类型故意用邻近的红/粉 ★
 *   信用卡和网络借贷在概念上是一类（都是负债），
 *   分到完全不相关的颜色会让人以为是两种毫不相干的账户；
 *   红配粉既能区分，又能一眼看出「这俩都在负债那边」。
 *   电话卡用青色：它是储蓄卡之外最常见的「存钱的卡」，
 *   取一个和绿色（储蓄卡）区分度高、又不抢眼的色位。
 *
 * ★ 别漏 ★
 *   ACCOUNT_TYPES 里每加一个真实类型，这里要补一个色位，
 *   否则饼图会掉到兜底色 '#1989FA'，和「网络支付」撞成同一个蓝。
 */
const ACCOUNT_TYPE_COLORS = {
  online: PIE_PALETTE[0],   // 蓝
  credit: PIE_PALETTE[3],   // 红
  loan: PIE_PALETTE[5],     // 粉（和信用卡同属负债）
  debit: PIE_PALETTE[2],    // 绿
  phone: PIE_PALETTE[8],    // 青
  cash: PIE_PALETTE[1],     // 橙
  prepaid: PIE_PALETTE[4]   // 紫
}

/* ------------------------------------------------------- 标签（项目）统计 */

/** 标签聚合主体 */
async function tagStatsByScope(scope, type) {
  const rows = await query(
    `SELECT tg.id, tg.name, tg.color,
            SUM(CASE WHEN COALESCE(t.exclude_from_stats, 0) = 0
                     THEN t.amount_cents ELSE 0 END) AS amt,
            COUNT(DISTINCT t.id) AS cnt
     FROM txn t
     JOIN txn_tag tt ON tt.txn_id = t.id
     JOIN tag tg ON tg.id = tt.tag_id
     WHERE t.deleted_at IS NULL AND t.type = ?${withScope('', scope)} AND tg.deleted_at IS NULL
     GROUP BY tg.id
     ORDER BY amt DESC`,
    [type].concat(scope.params)
  )
  return rows.filter((r) => (Number(r.amt) || 0) > 0).map((r) => ({
    id: r.id,
    name: r.name || '未命名',
    color: r.color || '#1989FA',
    amount: Number(r.amt) || 0,
    count: Number(r.cnt) || 0
  }))
}

export async function getTagStats(monthKey, type = 'expense') {
  return tagStatsByScope(monthScope(monthKey), type)
}

/**
 * 按任意日期区间的标签统计（结构与 getTagStats 相同）
 * @param {{startDay?:string,endDay?:string,monthKey?:string}} range
 * @param {'expense'|'income'} type
 */
export async function getTagStatsRange(range, type = 'expense') {
  return tagStatsByScope(rangeScope(range), type)
}

/** 未打标签的支出合计（提示用户补标签用） */
export async function getUntaggedAmount(monthKey) {
  return untaggedAmountByScope(monthScope(monthKey))
}

async function untaggedAmountByScope(scope) {
  const row = await queryOne(
    `SELECT COALESCE(SUM(t.amount_cents),0) AS amt
     FROM txn t
     WHERE t.deleted_at IS NULL AND t.type='expense' AND ${NOT_EXCLUDED_STATS}${withScope('', scope)}
       AND NOT EXISTS (SELECT 1 FROM txn_tag tt WHERE tt.txn_id = t.id)`,
    scope.params
  )
  return Number(row ? row.amt : 0)
}

/**
 * 按任意日期区间的未打标签支出合计
 * @param {{startDay?:string,endDay?:string,monthKey?:string}} range
 * @returns {Promise<number>} 分
 */
export async function getUntaggedAmountRange(range) {
  return untaggedAmountByScope(rangeScope(range))
}

/* ------------------------------------------------------------ 日趋势 */

/**
 * 按天聚合（区间版与按月版共用主体）
 * occurred_day 是 'YYYY-MM-DD' 文本，用 SUBSTR 取第 9~10 位即「日」。
 * 不用 DAY()（那是 MySQL 的），也不用 strftime（部分 Android 内核缺日期扩展）。
 */
async function trendByDay(scope) {
  return query(
    `SELECT t.occurred_day AS day_key,
            CAST(SUBSTR(t.occurred_day, 9, 2) AS INTEGER) AS d,
            COALESCE(SUM(CASE WHEN t.type='expense' THEN t.amount_cents ELSE 0 END),0) AS exp,
            COALESCE(SUM(CASE WHEN t.type='income'  THEN t.amount_cents ELSE 0 END),0) AS inc
     FROM txn t
     WHERE t.deleted_at IS NULL AND ${NOT_EXCLUDED_STATS}${withScope('', scope)}
     GROUP BY t.occurred_day
     ORDER BY t.occurred_day ASC`,
    scope.params
  )
}

/** 按月聚合 */
async function trendByMonth(scope) {
  return query(
    `SELECT t.month_key AS mk,
            COALESCE(SUM(CASE WHEN t.type='expense' THEN t.amount_cents ELSE 0 END),0) AS exp,
            COALESCE(SUM(CASE WHEN t.type='income'  THEN t.amount_cents ELSE 0 END),0) AS inc
     FROM txn t
     WHERE t.deleted_at IS NULL AND ${NOT_EXCLUDED_STATS}${withScope('', scope)}
     GROUP BY t.month_key
     ORDER BY t.month_key ASC`,
    scope.params
  )
}

export async function getDailyTrend(monthKey) {
  const mk = monthKey || toMonthKey()
  const rows = await trendByDay(monthScope(mk))

  const map = {}
  rows.forEach((r) => {
    map[Number(r.d)] = { expense: Number(r.exp) || 0, income: Number(r.inc) || 0 }
  })

  // 补全整月，图表需要连续数据
  const [y, m] = mk.split('-').map(Number)
  const total = new Date(y, m, 0).getDate()
  const out = []
  for (let d = 1; d <= total; d++) {
    const item = map[d] || { expense: 0, income: 0 }
    out.push({ day: d, ...item })
  }
  return out
}

/**
 * 按任意日期区间的趋势分桶
 *
 *   整月  → 按天分桶，label 为「日」号（如 '15'）
 *   整年  → 按月分桶，12 项，label 为月份号（如 '1'…'12'）
 *   单日  → 1 项，label 为该日的日号（如 '15'）
 *   自定义 → 看跨了几个月（见下）
 *   全部  → 按月分桶，只输出有交易的月份（无交易返回空数组）
 *
 * ★ 自定义区间的分桶规则（用户指定）★
 *   跨 1~2 个自然月 → 按天分桶（近一周、近一月都落在这里）；
 *   跨 3 个月以上   → 按月分桶（近半年、近一年、近五年）。
 *   判据用 utils/date.js 的 monthSpan，不是写死多少天 ——
 *   写死 62 天会让「7/1~8/31」（正好两个整月、62 天）卡在边界上，
 *   相邻两个月来回点会看到图表在日/月之间跳。
 *
 * ★ 自定义区间的天/月桶要「连续」★
 *   以前只输出有交易的那些桶，于是「近半年」画出来可能只有 2 根柱子，
 *   时间轴被压缩，看着像统计漏了月份。现在按区间补全空桶。
 *
 * @param {{startDay?:string,endDay?:string,monthKey?:string}} range
 * @returns {Promise<Array<{bucket:'day'|'month',label:string,expense:number,income:number}>>}
 */
export async function getDailyTrendRange(range) {
  const e = expandRange(range)
  const kind = classifyRange(e)
  const scope = rangeScope(range)

  if (kind === 'day') {
    const rows = await trendByDay(scope)
    const r = rows[0]
    const d = e.startDay ? Number(e.startDay.slice(8, 10)) : 0
    return [{
      bucket: 'day',
      label: d ? String(d) : 'D',
      expense: r ? Number(r.exp) || 0 : 0,
      income: r ? Number(r.inc) || 0 : 0
    }]
  }

  if (kind === 'month') {
    const rows = await trendByDay(scope)
    const map = {}
    rows.forEach((r) => {
      map[Number(r.d)] = { expense: Number(r.exp) || 0, income: Number(r.inc) || 0 }
    })
    const [y, m] = e.monthKey.split('-').map(Number)
    const total = new Date(y, m, 0).getDate()
    const out = []
    for (let d = 1; d <= total; d++) {
      const item = map[d] || { expense: 0, income: 0 }
      out.push({ bucket: 'day', label: String(d), expense: item.expense, income: item.income })
    }
    return out
  }

  // 整年 → 固定 12 个月，不足补 0
  if (kind === 'year') {
    const rows = await trendByMonth(scope)
    const year = e.startDay.slice(0, 4)
    const map = {}
    rows.forEach((r) => { map[r.mk] = r })
    const out = []
    for (const mk of monthListOfYear(year)) {
      const item = map[mk]
      out.push({
        bucket: 'month',
        label: String(Number(mk.slice(5, 7))),
        expense: item ? Number(item.exp) || 0 : 0,
        income: item ? Number(item.inc) || 0 : 0
      })
    }
    return out
  }

  // 自定义区间：按跨月数决定日/月分桶
  if (kind === 'custom') {
    const span = monthSpan(e.startDay, e.endDay)

    /*
     * 跨 1~2 个月 → 按天连续补全。
     * label 在跨月时写成「M/D」：两段里都有 15 号，只写「15」分不清是哪个月。
     */
    if (span > 0 && span <= TREND_DAY_MAX_MONTHS) {
      const rows = await trendByDay(scope)
      const map = {}
      rows.forEach((r) => {
        map[String(r.day_key)] = { expense: Number(r.exp) || 0, income: Number(r.inc) || 0 }
      })
      const crossMonth = e.startDay.slice(0, 7) !== e.endDay.slice(0, 7)
      const out = []
      let cur = e.startDay
      // 上限兜底：区间再长也不会超过 62 天（两个月），循环不可能爆
      for (let guard = 0; guard < 400; guard++) {
        const item = map[cur] || { expense: 0, income: 0 }
        const dayNum = String(Number(cur.slice(8, 10)))
        out.push({
          bucket: 'day',
          label: crossMonth ? `${Number(cur.slice(5, 7))}/${dayNum}` : dayNum,
          expense: item.expense,
          income: item.income
        })
        if (cur === e.endDay) break
        cur = shiftDay(cur, 1)
      }
      return out
    }

    // 跨 3 个月以上 → 按月连续补全（近半年 6 根、近一年 12 根，不是只画有数据的月份）
    const rows = await trendByMonth(scope)
    const map = {}
    rows.forEach((r) => { map[r.mk] = r })
    const out = []
    for (const mk of monthRangeList(e.startDay.slice(0, 7), e.endDay.slice(0, 7))) {
      const item = map[mk]
      out.push({
        bucket: 'month',
        label: String(Number(mk.slice(5, 7))),
        expense: item ? Number(item.exp) || 0 : 0,
        income: item ? Number(item.inc) || 0 : 0
      })
    }
    return out
  }

  // 全部（不限时间）：只输出有交易的月份 —— 全量可能横跨好几年，补全没意义
  const rows = await trendByMonth(scope)
  return rows.map((r) => ({
    bucket: 'month',
    label: String(Number(r.mk.slice(5, 7))),
    expense: Number(r.exp) || 0,
    income: Number(r.inc) || 0
  }))
}

/* ------------------------------------------------------------ 平均值 */

/** 平均值聚合主体（daysPassed 由调用方给，两套口径的「已过天数」定义不同） */
async function averagesByScope(scope, daysPassed, type = 'expense') {
  const row = await queryOne(
    `SELECT COALESCE(SUM(CASE WHEN COALESCE(t.exclude_from_stats, 0) = 0
                              THEN t.amount_cents ELSE 0 END),0) AS total,
            COUNT(*) AS cnt,
            COALESCE(SUM(CASE WHEN COALESCE(t.exclude_from_stats, 0) = 0
                              THEN 1 ELSE 0 END),0) AS stats_cnt
     FROM txn t WHERE t.deleted_at IS NULL AND t.type = ?${withScope('', scope)}`,
    [type].concat(scope.params)
  )
  const total = Number(row ? row.total : 0)
  // count 含全部流水；笔均金额只除以「计入收支」的笔数，避免均价被借还款拉低
  const cnt = Number(row ? row.cnt : 0)
  const statsCnt = Number(row ? row.stats_cnt : 0)

  // 最高单日
  const maxDay = await queryOne(
    `SELECT t.occurred_day AS day,
            SUM(CASE WHEN COALESCE(t.exclude_from_stats, 0) = 0
                     THEN t.amount_cents ELSE 0 END) AS amt
     FROM txn t WHERE t.deleted_at IS NULL AND t.type = ?${withScope('', scope)}
     GROUP BY t.occurred_day ORDER BY amt DESC LIMIT 1`,
    [type].concat(scope.params)
  )

  return {
    total,
    count: cnt,
    avgPerDay: daysPassed > 0 ? Math.round(total / daysPassed) : 0,
    avgPerTxn: statsCnt > 0 ? Math.round(total / statsCnt) : 0,
    daysPassed,
    maxDay: maxDay ? { day: maxDay.day, amount: Number(maxDay.amt) || 0 } : null
  }
}

export async function getAverages(monthKey) {
  const mk = monthKey || toMonthKey()
  const { passed } = monthProgress(mk)
  return averagesByScope(monthScope(mk), passed)
}

/**
 * 区间内的已过天数
 *   整月 → 该月到今天为止的天数（未来月为 0）
 *   整年 → 该年 1/1 到今天的天数（过去年为全年）
 *   单日 → 1（未来日为 0）
 *   全部 → 库里最早交易 ~ 今天（无数据为 0）
 */
async function rangeDaysPassed(range) {
  const e = expandRange(range)
  const kind = classifyRange(e)
  const today = toDayKey()

  // 不限时间：库里最早交易 ~ 今天；无数据则 0
  if (kind === 'all') {
    const row = await queryOne(`SELECT MIN(t.occurred_day) AS d FROM txn t WHERE t.deleted_at IS NULL`)
    const first = row && row.d ? String(row.d) : ''
    if (!first || first > today) return 0
    return dayDiffInclusive(first, today)
  }

  // 整年：实际有数据的最早一天 ~ 今天（不超出该年）
  if (kind === 'year') {
    const scope = rangeScope(range)
    const row = await queryOne(
      `SELECT MIN(t.occurred_day) AS d FROM txn t WHERE t.deleted_at IS NULL${withScope('', scope)}`,
      scope.params
    )
    const first = row && row.d ? String(row.d) : ''
    if (!first) return 0
    const end = e.endDay < today ? e.endDay : today
    if (end < first) return 0
    return dayDiffInclusive(first, end)
  }

  // 自定义区间：用区间内「最早一笔 ~ 最晚一笔」的实际跨度（用户指定）
  //
  // ★ 为什么不再用「区间起止与今天的交集」★
  //   用户选「近一月」时可能只有 3 天有账，按 30 天算日均会把数字压得很小，
  //   看着像「这个月花得很少」，其实是分母被空白天数摊薄了。
  //   改成真实记账跨度后，日均表达的是「有账的那几天平均花了多少」。
  //
  // ★ 为什么是「含首尾的天数」而不是纯差值 ★
  //   只有一笔时最早 == 最晚，纯差值是 0，日均就成了 0（除零保护生效）；
  //   dayDiffInclusive 是含首尾的算法，单笔正好得到 1，日均就等于这笔钱本身。
  //
  // ★ 一笔都没有时返回 0 ★
  //   调用方 getAveragesRange 里是 daysPassed > 0 ? total / daysPassed : 0，
  //   所以给 0 就是「日均 0」，不会出 NaN。
  if (kind === 'custom') {
    const scope = rangeScope(range)
    const row = await queryOne(
      `SELECT MIN(t.occurred_day) AS first_day, MAX(t.occurred_day) AS last_day
       FROM txn t WHERE t.deleted_at IS NULL${withScope('', scope)}`,
      scope.params
    )
    const firstDay = row && row.first_day ? String(row.first_day) : ''
    const lastDay = row && row.last_day ? String(row.last_day) : ''
    if (!firstDay || !lastDay) return 0
    return dayDiffInclusive(firstDay, lastDay)
  }

  // 整月 / 单日：区间起止与今天的交集
  const start = e.startDay
  const end = e.endDay || e.startDay
  const effEnd = end < today ? end : today
  if (effEnd < start) return 0
  return dayDiffInclusive(start, effEnd)
}

/**
 * 按任意日期区间的平均值
 * @param {{startDay?:string,endDay?:string,monthKey?:string}} range
 * @param {'expense'|'income'} type 统计支出还是收入
 * @returns {Promise<{total:number,count:number,avgPerDay:number,avgPerTxn:number,daysPassed:number,maxDay:object|null}>}
 */
export async function getAveragesRange(range, type = 'expense') {
  const daysPassed = await rangeDaysPassed(range)
  return averagesByScope(rangeScope(range), daysPassed, type)
}

/**
 * 各分类的平均值
 *
 * 用户要求「平均值要显示各个类别的平均值」——
 * 光有总体的日均/笔均不够，还要看每个分类各自的平均值，
 * 才能知道「餐饮平均花多少」还是「购物平均花多少」。
 *
 * @param {{startDay?:string,endDay?:string,monthKey?:string}} range
 * @param {'expense'|'income'} type
 * @returns {Promise<Array<{id:string,name:string,icon:string,color:string,
 *   amount:number,count:number,avgPerTxn:number,avgPerDay:number,totalDays:number}>>}
 */
export async function getCategoryAveragesRange(range, type = 'expense') {
  const scope = rangeScope(range)
  const daysPassed = await rangeDaysPassed(range)

  const rows = await query(
    `SELECT COALESCE(c.parent_id, c.id) AS root_id,
            SUM(CASE WHEN COALESCE(t.exclude_from_stats, 0) = 0
                     THEN t.amount_cents ELSE 0 END) AS amt,
            COUNT(*) AS cnt,
            COALESCE(SUM(CASE WHEN COALESCE(t.exclude_from_stats, 0) = 0
                              THEN 1 ELSE 0 END),0) AS stats_cnt
     FROM txn t
     LEFT JOIN category c ON c.id = t.category_id
     WHERE t.deleted_at IS NULL AND t.type = ?${withScope('', scope)}
     GROUP BY root_id
     ORDER BY amt DESC`,
    [type].concat(scope.params)
  )

  if (rows.length === 0) return []

  // 只保留有金额的分类；count 含全部流水，avgPerTxn 只除以计入收支的笔数
  const shown = rows.filter((r) => (Number(r.amt) || 0) > 0)

  // 取一级分类的名称、图标、颜色
  const ids = shown.map((r) => r.root_id).filter(Boolean)
  let cats = []
  if (ids.length > 0) {
    cats = await query(
      `SELECT id, name, icon, color FROM category WHERE id IN (${ids.map(() => '?').join(',')})`,
      ids
    )
  }
  const catMap = {}
  cats.forEach((c) => { catMap[c.id] = c })

  return shown.map((r) => {
    const meta = catMap[r.root_id] || {}
    const amount = Number(r.amt) || 0
    const count = Number(r.cnt) || 0
    const statsCnt = Number(r.stats_cnt) || 0
    return {
      // ★ 分类被删除后 root_id 为 NULL —— 给个非空 id 给列表 key 用
      id: r.root_id || 'none',
      name: meta.name || '未分类',
      icon: meta.icon || 'more',
      color: meta.color || '#969799',
      amount,
      count,
      // 笔均：该分类平均每笔花多少（分母只含计入收支的笔数）
      avgPerTxn: statsCnt > 0 ? Math.round(amount / statsCnt) : 0,
      // 日均：该分类平均每天花多少
      avgPerDay: daysPassed > 0 ? Math.round(amount / daysPassed) : 0,
      totalDays: daysPassed
    }
  })
}

/**
 * 各二级分类的平均值（平均值面板的下拉可选「二级分类」）
 *
 * 统计页「平均值」面板默认显示一级分类（getCategoryAveragesRange），
 * 但用户要能切到二级分类（午餐、外卖、房租…）。
 * 二级聚合按 t.category_id 分组，配色沿用 PIE_PALETTE（与分类统计饼图一致）。
 *
 * ★ 与 getCategoryAveragesRange 的结构保持一致 ★
 *   这样页面拿到数据后，渲染逻辑可以复用同一段模板。
 *
 * @param {{startDay?:string,endDay?:string,monthKey?:string}} range
 * @param {'expense'|'income'} type
 * @returns {Promise<Array<{id:string,name:string,icon:string,color:string,
 *   parentName:string,amount:number,count:number,avgPerTxn:number,avgPerDay:number,totalDays:number}>>}
 */
export async function getSubCategoryAveragesRange(range, type = 'expense') {
  const scope = rangeScope(range)
  const daysPassed = await rangeDaysPassed(range)

  const rows = await query(
    `SELECT t.category_id AS id,
            c.name, c.icon, c.color,
            COALESCE(p.name, '未分类') AS parent_name,
            SUM(CASE WHEN COALESCE(t.exclude_from_stats, 0) = 0
                     THEN t.amount_cents ELSE 0 END) AS amt,
            COUNT(*) AS cnt,
            COALESCE(SUM(CASE WHEN COALESCE(t.exclude_from_stats, 0) = 0
                              THEN 1 ELSE 0 END),0) AS stats_cnt
     FROM txn t
     LEFT JOIN category c ON c.id = t.category_id
     LEFT JOIN category p ON p.id = c.parent_id
     WHERE t.deleted_at IS NULL AND t.type = ?${withScope('', scope)}
     GROUP BY t.category_id
     ORDER BY amt DESC`,
    [type].concat(scope.params)
  )

  return rows.filter((r) => (Number(r.amt) || 0) > 0).map((r, i) => {
    const amount = Number(r.amt) || 0
    const count = Number(r.cnt) || 0
    const statsCnt = Number(r.stats_cnt) || 0
    return {
      // ★ 分类被删除后 id 为 NULL —— 给个非空 id 给列表 key 用
      id: r.id || 'none',
      name: r.name || '未分类',
      icon: r.icon || 'more',
      color: PIE_PALETTE[i % PIE_PALETTE.length],
      parentName: r.parent_name || '未分类',
      amount,
      count,
      // 笔均：该分类平均每笔花多少（分母只含计入收支的笔数）
      avgPerTxn: statsCnt > 0 ? Math.round(amount / statsCnt) : 0,
      // 日均：该分类平均每天花多少
      avgPerDay: daysPassed > 0 ? Math.round(amount / daysPassed) : 0,
      totalDays: daysPassed
    }
  })
}

/* ---------------------------------------------------------- Top N 流水 */

/**
 * Top N 流水主体。
 *
 * ★ 为什么把 type 做成参数 ★
 *   AI 对话现在要同时给出「支出最高的几笔」和「收入最高的几笔」，
 *   两者的 SQL 只差 type 一个条件，没必要复制两份查询。
 *   统计口径仍然只认 exclude_from_stats = 0：
 *   借入/借出、待报销这些资金往来不能混进「最高收入 / 最高支出」。
 *
 * @param {object} scope rangeScope/monthScope 的结果
 * @param {number} limit
 * @param {'expense'|'income'} type
 */
async function topTxnsByScope(scope, limit, type = 'expense') {
  const sqlType = type === 'income' ? 'income' : 'expense'
  const rows = await query(
    `SELECT t.id, t.amount_cents, t.note, t.occurred_day, t.occurred_at,
            c.name AS category_name, c.icon AS category_icon, c.color AS category_color,
            a.name AS account_name, a.icon AS account_icon
     FROM txn t
     LEFT JOIN category c ON c.id = t.category_id
     LEFT JOIN account  a ON a.id = t.account_id
     WHERE t.deleted_at IS NULL AND t.type = ? AND ${NOT_EXCLUDED_STATS}${withScope('', scope)}
     ORDER BY t.amount_cents DESC
     LIMIT ?`,
    [sqlType].concat(scope.params, [Number(limit) || 10])
  )

  /*
   * 一次性把这 10 笔的标签查出来
   *
   * ★ 为什么不用逐笔 getTxnTags ★
   *   Top 10 最多 10 条，逐条查就是 10 次 SQLite 往返；
   *   这里一次 IN 查询后按 txn_id 分组，页面直接拿 t.tags。
   *   ★ 标签按 sort / created_at 排序 ★
   *   和标签管理页、流水徽标保持同一个展示顺序。
   */
  const ids = rows.map((r) => r.id)
  const tagMap = {}
  if (ids.length > 0) {
    const tagRows = await query(
      `SELECT tt.txn_id AS txn_id, tg.id, tg.name, tg.color
       FROM txn_tag tt
       JOIN tag tg ON tg.id = tt.tag_id
       WHERE tt.txn_id IN (${ids.map(() => '?').join(',')})
         AND tg.deleted_at IS NULL
       ORDER BY tg.sort ASC, tg.created_at ASC`,
      ids
    )
    for (const tr of tagRows) {
      if (!tagMap[tr.txn_id]) tagMap[tr.txn_id] = []
      tagMap[tr.txn_id].push({ id: tr.id, name: tr.name, color: tr.color || '' })
    }
  }

  return rows.map((r) => ({
    ...r,
    amount_cents: Number(r.amount_cents) || 0,
    occurred_at: Number(r.occurred_at) || 0,
    tags: tagMap[r.id] || []
  }))
}

/**
 * 同比 / 环比变化：所选区间 vs 对比区间
 *
 * ★ 口径（用户本轮重新定义）★
 *   同比（默认）：**去年同期** —— 起止日期各往前推一年，2/29 夹到 2/28。
 *   环比：**上一周期** ——
 *     · 整年 → 上一年同期
 *     · 单日 → 前一天
 *     · 整月 / 从 1 号开始的月内区间 → 上个月同期
 *     · 多个完整自然月 → 紧挨着的前 N 个完整月
 *     · 其它滚动 / 自定义区间 → 紧挨着的上一段等长区间
 *   具体换算全在 utils/compareRange.js 的 buildCompareRange()，
 *   那里有完整分支与月末夹取，页面和测试共用同一份实现。
 *
 * ★ 对比窗口：用「所选范围内第一笔到最后一笔交易」★
 *   不是拿所选区间的空白历首尾去对齐：
 *   用户选「近一月」但只有 11/05~11/12 有账时，当前段就是 11/05~11/12，
 *   同比 = 去年 11/05~11/12，环比按上一周期规则换算。
 *   首尾取数用与对比查询同一套筛选条件（日期 / 类型 / 账户 / 分类 / 标签 /
 *   关键词），但只认参与收支统计的流水；没有可用流水时返回 null。
 *
 * ★ 「今天」★
 *   如果区间终点晚于今天，当前段仍会先截到今天；
 *   时间窗口里没有流水的那几天照样占位置 —— 对比的前提是时间对齐，
 *   不是数据等量。
 *
 * ★ 为什么返回分类维度的数组 ★
 *   面板下段要「每类别一行：分类名 + 变化值 + 百分比 + 双向柱状图」，
 *   所以必须给出每个分类在两段里的金额，前端才能算增减、画左右柱子。
 *
 * @param {{startDay?:string,endDay?:string,monthKey?:string}} range
 * @param {{level?:'root'|'sub', type?:'expense'|'income', today?:string}} [opt]
 *   level = 一级（默认，按一级分类归并）/ 二级（按二级分类，没有二级的归到自己）
 *   type  = 支出（默认）/ 收入 —— 决定下方分类列表走哪个方向
 *   mode  = 'yoy' 同比（默认，去年同期）/ 'mom' 环比（上一周期）
 *   today = 可注入的「今天」，测试用；不传给真实今天
 * @returns {Promise<null|{
 *   align:'year'|'month'|'span', clipped:boolean,
 *   curStart:string, curEnd:string, prevStart:string, prevEnd:string,
 *   current:{expense:number,income:number,balance:number,count:number},
 *   previous:{expense:number,income:number,balance:number,count:number},
 *   categories:Array<{id:string,name:string,color:string,
 *     current:number,previous:number,diff:number,pct:number|null}>
 * }>} null = 该区间算不出对比（不限时间 / 全在未来）
 */
/**
 * 所选区间内第一笔 / 最后一笔交易的日期。
 *
 * ★ 为什么对比窗口不用所选区间的首尾 ★
 *   用户选「近一月」时，真正有数据的可能只有其中 8 天。
 *   拿整整 30 天的区间去对齐「去年同期」，对比日期会包含一大段空白；
 *   用户要的是「所选范围内第一笔到最后一笔交易」这个真实数据窗口。
 *
 * ★ 口径必须和对比查询一致 ★
 *   用同一个 rangeScope()（日期 + 类型 / 账户 / 分类 / 标签 / 关键词），
 *   只额外排除已删除流水；这样找到的首尾就是参与对比的那批流水。
 *
 * @param {object} range
 * @returns {Promise<null|{firstDay:string,lastDay:string}>}
 */
async function getTxnDayBounds(range) {
  const scope = rangeScope(range)
  const where = scope.where
    ? `${scope.where} AND t.deleted_at IS NULL AND ${NOT_EXCLUDED_STATS}`
    : `t.deleted_at IS NULL AND ${NOT_EXCLUDED_STATS}`
  const row = await queryOne(
    `SELECT MIN(t.occurred_day) AS first_day,
            MAX(t.occurred_day) AS last_day
     FROM txn t
     WHERE ${where}`,
    scope.params
  )
  const firstDay = row && row.first_day ? String(row.first_day) : ''
  const lastDay = row && row.last_day ? String(row.last_day) : ''
  return firstDay && lastDay ? { firstDay, lastDay } : null
}

export async function getPeriodComparison(range, opt = {}) {
  const level = opt.level === 'sub' ? 'sub' : 'root'
  const type = opt.type === 'income' ? 'income' : 'expense'
  /*
   * mode：'yoy' 同比（默认）/ 'mom' 环比
   *
   * ★ 为什么同一个函数出两个面板 ★
   *   两者的数据形状完全一样（两段总账 + 分类维度增减），
   *   只有「对比窗口怎么算」不同。写两份就是两份 SQL 要实现同样的
   *   排除口径（exclude_from_stats / type / 归并方式），迟早一边漏一个条件。
   */
  const mode = opt.mode === 'mom' ? 'mom' : 'yoy'

  /*
   * 不限时间（全部）没有对比；有日期 / 月份范围时，
   * 先取「所选范围内第一笔到最后一笔交易」的真实数据窗口。
   */
  const hasScope = !!(range && (range.startDay || range.endDay || range.monthKey))
  if (!hasScope) return null
  const bounds = await getTxnDayBounds(range)
  if (!bounds) return null

  const cr = buildCompareRange(
    { ...range, startDay: bounds.firstDay, endDay: bounds.lastDay },
    opt.today || toDayKey(),
    mode
  )
  if (!cr) return null

  /* 两段各查一次总账（同一条 SQL，只换 where 参数） */
  const sumOf = async (startDay, endDay) => {
    /*
     * ★ 对比窗口也要带上「更多筛选」★
     *   同比/环比比的是两段流水的同一批账户/分类/标签，
     *   否则当前区间筛了账户、上期却没筛，百分比会完全失真。
     */
    const scope = rangeScope({ ...range, startDay, endDay, monthKey: '' })
    const row = await queryOne(
      `SELECT COALESCE(SUM(CASE WHEN t.type='expense' THEN t.amount_cents ELSE 0 END),0) AS exp,
              COALESCE(SUM(CASE WHEN t.type='income'  THEN t.amount_cents ELSE 0 END),0) AS inc,
              COUNT(*) AS cnt
       FROM txn t
       WHERE t.deleted_at IS NULL AND ${NOT_EXCLUDED_STATS}${withScope('', scope)}`,
      scope.params
    )
    const exp = Number(row ? row.exp : 0)
    const inc = Number(row ? row.inc : 0)
    return { expense: exp, income: inc, balance: inc - exp, count: Number(row ? row.cnt : 0) }
  }

  const current = await sumOf(cr.curStart, cr.curEnd)
  const previous = await sumOf(cr.prevStart, cr.prevEnd)

  /*
   * 分类维度
   *
   * ★ 一级 / 二级两种归并 ★
   *   一级：COALESCE(c.parent_id, c.id) —— 二级都向上归并到一级，
   *         交易没有分类时 root_id 为 NULL，统一落到「未分类」。
   *   二级：直接按 t.category_id 分，没有二级的交易自然就是他那个分类本身，
   *         和统计页「分类统计」的二级口径完全一致。
   *
   * ★ 二级的配色按序号取调色板 ★
   *   二级分类种子里继承父级色，同一支下的几个二级是同一个颜色，
   *   一列柱子看着像同一类被拆成好几个，所以按序取互不相同的颜色。
   */
  const catOf = async (startDay, endDay) => {
    /*
     * ★ 一级模式下的名字/颜色必须取**父分类**的（本轮第 9a 条）★
     *   用户反馈「一级二级分类切换逻辑有误，现实的分类很杂乱」。
     *   根因：原来无论哪个层级都用 `c.name / c.color`（c = 交易挂的**叶子**分类），
     *   而分组键是 `COALESCE(c.parent_id, c.id)`。
     *   于是一级模式下「餐饮食品」这一组的名字，取到的是该组里
     *   某一笔交易碰巧用的那个二级名（「午餐」「外卖」「奶茶」…随 SQL 返回顺序），
     *   同一个一级分类在不同区间会显示成不同的名字 —— 看着就是「很杂乱」。
     *   现在额外 LEFT JOIN 父分类 p：一级模式取 p.name/p.color，
     *   二级模式仍取叶子自己的。（和统计页「分类统计」的取法统一。）
     */
    const isRoot = level !== 'sub'
    const groupCol = isRoot ? 'COALESCE(c.parent_id, c.id)' : 't.category_id'
    const nameExpr = isRoot ? "COALESCE(p.name, c.name, '未分类')" : "COALESCE(c.name, '未分类')"
    const colorExpr = isRoot ? "COALESCE(p.color, c.color, '#969799')" : "COALESCE(c.color, '#969799')"
    const scope = rangeScope({ ...range, startDay, endDay, monthKey: '' })
    const rows = await query(
      `SELECT ${groupCol} AS root_id,
              ${nameExpr} AS name,
              ${colorExpr} AS color,
              SUM(t.amount_cents) AS amt,
              COUNT(*) AS cnt
       FROM txn t
       LEFT JOIN category c ON c.id = t.category_id
       LEFT JOIN category p ON p.id = c.parent_id
       WHERE t.deleted_at IS NULL AND t.type = ? AND ${NOT_EXCLUDED_STATS}${withScope('', scope)}
       GROUP BY root_id`,
      [type].concat(scope.params)
    )
    const map = {}
    for (const r of rows) {
      const key = r.root_id || 'none'
      map[key] = {
        id: key,
        name: r.name || '未分类',
        color: r.color || '#969799',
        amount: Number(r.amt) || 0,
        count: Number(r.cnt) || 0
      }
    }
    return map
  }

  const curCats = await catOf(cr.curStart, cr.curEnd)
  const prevCats = await catOf(cr.prevStart, cr.prevEnd)

  const allKeys = new Set([...Object.keys(curCats), ...Object.keys(prevCats)])
  const categories = Array.from(allKeys).map((key) => {
    const c = curCats[key] || prevCats[key]
    const cur = (curCats[key] || {}).amount || 0
    const prev = (prevCats[key] || {}).amount || 0
    return {
      id: key,
      name: c.name,
      color: c.color,
      current: cur,
      previous: prev,
      diff: cur - prev,
      /*
       * ★ 百分比在这里一次算好，不让页面各算各的 ★
       *   上期为 0 时 changePercent 返回 null（页面显示「新增」），
       *   两处各写一遍三元表达式，迟早一边算成 +100%、一边算成无限。
       */
      pct: changePercent(cur, prev)
    }
  })
  // 按「变化绝对值」降序：变化最大的排前面，扫一眼先看到重点
  categories.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))

  // ★ 二级配色：按当前顺序从调色板取，保证相邻两根柱子颜色不同 ★
  if (level === 'sub') {
    categories.forEach((c, i) => { c.color = PIE_PALETTE[i % PIE_PALETTE.length] })
  }

  return {
    align: cr.align,
    clipped: cr.clipped,
    curStart: cr.curStart,
    curEnd: cr.curEnd,
    prevStart: cr.prevStart,
    prevEnd: cr.prevEnd,
    current,
    previous,
    categories: categories.slice(0, 20)
  }
}

/**
 * 恩格尔系数（食品支出 / 总支出）
 *
 * ★ 「哪些算食品」由**用户自己在组件管理页选**（本轮第 3 条）★
 *   早期版本是让 AI 按分类名猜，用户明确要求删掉那套逻辑：
 *   AI 判定既不稳定（同样的分类名两次可能给不同答案），
 *   也永远不如用户自己清楚「我这几个分类是吃饭花的」。
 *   选择结果存在 setting 的 `engelFoodCategories`（分类 id 数组，
 *   一级或二级都行 —— 勾二级就只算那个二级，勾一级就算整个大类），
 *   见 api/engel.js 与 pages/settings/stats-panels.vue。
 *   这个函数只负责按给定的分类 id 算比例，不参与「选哪些」的判断。
 *
 * @param {{startDay?:string,endDay?:string,monthKey?:string}} range
 * @param {string[]} foodCategoryIds 被认为是「吃」的分类 id（一级或二级）
 */
export async function getEngelCoefficient(range, foodCategoryIds = []) {
  const scope = rangeScope(range)

  const row = await queryOne(
    `SELECT COALESCE(SUM(t.amount_cents),0) AS total
     FROM txn t
     WHERE t.deleted_at IS NULL AND t.type='expense' AND ${NOT_EXCLUDED_STATS}${withScope('', scope)}`,
    scope.params
  )
  const total = Number(row ? row.total : 0) || 0

  if (total === 0) return { total: 0, food: 0, ratio: 0, foodIds: foodCategoryIds }

  const ids = Array.isArray(foodCategoryIds) ? foodCategoryIds.filter(Boolean) : []
  if (ids.length === 0) return { total, food: 0, ratio: 0, foodIds: [] }

  const placeholders = ids.map(() => '?').join(',')
  /*
   * ★ 一级 id 和二级 id 都要能命中（本轮用户第 2 条）★
   *   组件管理页现在复用「选二级分类」那个弹层，所以用户勾的是**二级分类**
   *   （也可能勾到某个没有二级的一级分类）。
   *   只写 COALESCE(c.parent_id, c.id) IN (...) 的话：
   *     · 勾一级 id → 对二级流水得到 parent_id，命中；对直接挂一级的流水
   *       得到自身 id，命中 → 等价于「选整个大类」，OK。
   *     · 勾二级 id → 对那条二级流水却得到 **parent_id**，永远不等于二级 id
   *       → 一分钱都不会被算进食品支出，恩格尔系数恒为 0。
   *   所以补一个 `OR c.id IN (...)`：让「勾了哪一级就精确算哪一级」。
   *
   * ★ 为什么不会算两遍 ★
   *   条件写在同一行的 WHERE 里，一行流水最多被 SUM 一次；
   *   同时勾了父级和子级也只是让这行命中两个条件，不影响聚合结果。
   */
  const foodRow = await queryOne(
    `SELECT COALESCE(SUM(t.amount_cents),0) AS food
     FROM txn t
     LEFT JOIN category c ON c.id = t.category_id
     WHERE t.deleted_at IS NULL AND t.type='expense' AND ${NOT_EXCLUDED_STATS}${withScope('', scope)}
       AND (COALESCE(c.parent_id, c.id) IN (${placeholders}) OR c.id IN (${placeholders}))`,
    scope.params.concat(ids, ids)
  )
  const food = Number(foodRow ? foodRow.food : 0) || 0
  return {
    total,
    food,
    // 百分比保留 1 位小数（恩格尔系数习惯用百分数）
    ratio: Math.round((food / total) * 1000) / 10,
    foodIds: ids
  }
}

/* ------------------------------------------------------ 储蓄率 / 预算执行 */

/**
 * 储蓄率 = 结余 ÷ 收入
 *
 * ★ 为什么用「结余 ÷ 收入」而不是「(收入-支出) ÷ 收入」★
 *   两个式子在数学上完全一样（结余就是这么算的）。
 *   用结余只是因为它是 overview 已经算好的字段，少一次减法、少一个错的机会。
 *
 * ★ 收入为 0 时返回 null，不返回 0 ★
 *   「这个月没收入」和「这个月一分没存下」是两件完全不同的事。
 *   返回 0 会让页面写「储蓄率 0%」，用户以为自己月光了；
 *   返回 null 让页面能说「这段时间没有收入」。
 *
 * ★ 结余为负也算得出来（负数储蓄率）★
 *   花超了就是负储蓄率，那正是用户需要看到的信号，不能夹到 0。
 *
 * @param {{startDay?:string,endDay?:string,monthKey?:string}} range
 * @returns {Promise<{income:number,expense:number,balance:number,
 *   rate:number|null,savedCents:number}>} rate 是百分比（-100 ~ 100 通常）
 */
export async function getSavingsRate(range) {
  const scope = rangeScope(range)
  const row = await queryOne(
    `SELECT COALESCE(SUM(CASE WHEN t.type='income'  THEN t.amount_cents ELSE 0 END),0) AS inc,
            COALESCE(SUM(CASE WHEN t.type='expense' THEN t.amount_cents ELSE 0 END),0) AS exp
     FROM txn t
     WHERE t.deleted_at IS NULL AND ${NOT_EXCLUDED_STATS}${withScope('', scope)}`,
    scope.params
  )
  const income = Number(row ? row.inc : 0)
  const expense = Number(row ? row.exp : 0)
  const balance = income - expense
  /*
   * ★ 保留 1 位小数，且不四舍五入到整数 ★
   *   储蓄率 12.5% 和 13% 在用户眼里是两个不同的自己，
   *   而且月度数据本来就粗，多给一位是必要的。
   */
  const rate = income > 0 ? Math.round((balance / income) * 1000) / 10 : null
  return { income, expense, balance, rate, savedCents: Math.max(balance, 0) }
}

/**
 * 预算执行情况（统计页面板用）
 *
 * ★ 与预算管理页的口径必须完全一致 ★
 *   所以这里**不重写算法**，直接复用 getBudgetUsageRange()。
 *   自己再写一遍「已用 / 额度」的话，统计页说用了 80%、预算页说 85%，
 *   用户会以为哪边算错了 —— 而实际上只是两处漏了同一个「不计入预算」条件。
 *
 * ★ 总额度只算月预算，不再把子预算加进来（用户本轮要求）★
 *   用户原话：「修改统计页面的预算执行情况逻辑，应该只加和月预算，
 *   为什么要加和子预算，而且预算下方应该只显示子预算而不显示月预算」。
 *
 *   以前是「各条预算额度直接求和」，那样会算成「月预算 + 所有子预算」——
 *   可子预算花的就是月预算那同一笔钱，两者是**包含关系**不是并列关系。
 *   月预算 3000、子预算 1000+800，旧算法得出「总额度 4800」，
 *   那是个根本不存在的数字，用户看到的执行率也因此永远偏低。
 *
 *   现在：总额度 = 月预算那一条的额度；已用 = 月预算那一条的已用。
 *   子预算只出现在下方的明细列表里，各自看各自的执行率。
 *
 * @param {{startDay?:string,endDay?:string,monthKey?:string}} range
 * @returns {Promise<{hasBudget:boolean,limit:number,used:number,
 *   remaining:number,percent:number,over:boolean,items:Array}>}
 */
export async function getBudgetExecution(range) {
  let list = []
  try {
    list = await getBudgetUsageRange(range)
  } catch (e) {
    console.warn('[stats] 预算执行查询失败:', e && e.message)
    list = []
  }
  const arr = Array.isArray(list) ? list : []

  /*
   * 月预算与子预算分开两份
   *
   * ★ 没有月预算就不算「有预算」★
   *   子预算是月预算的子额度（createBudget 里有硬校验：
   *   没设月预算不允许建子预算），所以正常情况下不会出现
   *   「有子预算没月预算」。真出现了（老数据/导入异常）也不
   *   拿子预算去凑总数 —— 那又会回到「把包含关系当并列」的老问题。
   */
  const totalRow = arr.find((b) => b.scope === 'total') || null
  const subRows = arr.filter((b) => b.scope === 'category')

  if (!totalRow) {
    return { hasBudget: false, limit: 0, used: 0, remaining: 0, percent: 0, over: false, items: [] }
  }

  const limit = Number(totalRow.limit) || 0
  const used = Number(totalRow.used) || 0
  const remaining = limit - used

  return {
    hasBudget: true,
    limit,
    used,
    remaining,
    percent: limit > 0 ? Math.round((used / limit) * 1000) / 10 : 0,
    over: used > limit,
    /*
     * ★ 下方明细只列子预算，不含月预算本身 ★
     *   上面的「已用 / 总额度」讲的就是月预算，
     *   下面再重复一遍月预算那一行是冗余信息，还容易让人以为
     *   总额度是「月预算 + 那行月预算」。
     *
     * ★ 逐条按执行率降序 ★
     *   最可能超支的排最上面，用户一眼看到该管哪一条。
     */
    items: subRows
      .map((b) => ({
        id: b.id,
        name: b.name,
        icon: b.icon,
        limit: Number(b.limit) || 0,
        used: Number(b.used) || 0,
        remaining: Number(b.remaining) || 0,
        percent: Number(b.percent) || 0,
        over: !!b.over
      }))
      .sort((a, b) => b.percent - a.percent)
      .slice(0, 5)
  }
}

export async function getTopExpenses(monthKey, limit = 10) {
  return topTxnsByScope(monthScope(monthKey), limit, 'expense')
}

/**
 * 按任意日期区间的 Top N 支出（结构与 getTopExpenses 相同）
 * @param {{startDay?:string,endDay?:string,monthKey?:string}} range
 * @param {number} limit
 */
export async function getTopExpensesRange(range, limit = 10) {
  return topTxnsByScope(rangeScope(range), limit, 'expense')
}

export async function getTopIncome(monthKey, limit = 10) {
  return topTxnsByScope(monthScope(monthKey), limit, 'income')
}

/**
 * 按任意日期区间的 Top N 收入。
 *
 * 与支出 Top N 共用同一套查询/标签补全逻辑：
 * 收入同样只统计 exclude_from_stats = 0 的流水，
 * 借入、借款收回这类资金往来不会被当成「收入最高」。
 *
 * @param {{startDay?:string,endDay?:string,monthKey?:string}} range
 * @param {number} limit
 */
export async function getTopIncomeRange(range, limit = 10) {
  return topTxnsByScope(rangeScope(range), limit, 'income')
}

/* ------------------------------------------------------------ 预算情况 */

/**
 * 把预算挂的类别一次性查出来，按预算 id 分组。
 *
 * ★ 为什么以关联表为准 ★
 *   v18 起一条子预算可以挂多个类别，真正来源是 budget_category；
 *   budget.category_id 只是「第一个类别」的冗余列（给老版本 App 兜底显示）。
 *
 * ★ 为什么要留单列兜底 ★
 *   migrate() 对单条迁移是「失败只 log、版本号照样推进」的，
 *   万一 v18 的回填没跑成，关联表就是空的 ——
 *   这时退回单列 category_id，用户升级后预算至少还能正常显示和使用。
 *
 * @param {Array<Object>} budgets budget 表的行
 * @returns {Promise<Object<string, Array<{id:string,name:string,icon:string}>>>}
 */
async function loadBudgetCategories(budgets) {
  const list = Array.isArray(budgets) ? budgets : []
  const ids = list.filter((b) => b.scope === 'category').map((b) => b.id)
  const map = {}
  if (ids.length === 0) return map

  const rows = await query(
    `SELECT bc.budget_id AS bid, c.id AS cid, c.name AS cname, c.icon AS cicon, c.color AS ccolor
     FROM budget_category bc
     JOIN category c ON c.id = bc.category_id AND c.deleted_at IS NULL
     WHERE bc.budget_id IN (${ids.map(() => '?').join(',')})
     ORDER BY c.sort ASC, c.created_at ASC`,
    ids
  )
  rows.forEach((r) => {
    if (!map[r.bid]) map[r.bid] = []
    map[r.bid].push({
      id: r.cid,
      name: r.cname || '',
      icon: r.cicon || '',
      color: r.ccolor || ''
    })
  })

  const legacy = list.filter((b) => b.scope === 'category' && !map[b.id] && b.category_id)
  if (legacy.length > 0) {
    const catIds = legacy.map((b) => b.category_id)
    const catRows = await query(
      `SELECT id, name, icon, color FROM category
       WHERE deleted_at IS NULL AND id IN (${catIds.map(() => '?').join(',')})`,
      catIds
    )
    const byId = {}
    catRows.forEach((c) => {
      byId[c.id] = { id: c.id, name: c.name || '', icon: c.icon || '', color: c.color || '' }
    })
    legacy.forEach((b) => {
      const c = byId[b.category_id]
      if (c) map[b.id] = [c]
    })
  }

  return map
}

/**
 * 预算的展示名。
 *
 *   月预算 -> 固定「月预算」
 *   子预算 -> 用户起的名字优先；没起名就按挂的类别拼：
 *             一个类别用它的名字；两个用「A、B」；
 *             再多用「A、B 等N项」—— 一行放不下太多字。
 */
function budgetDisplayName(b, cats) {
  if (b.scope === 'total') return '月预算'
  const name = String(b.name || '').trim()
  if (name) return name
  const names = (cats || []).map((c) => c.name).filter(Boolean)
  if (names.length === 0) return '已删除分类'
  if (names.length === 1) return names[0]
  if (names.length === 2) return names.join('、')
  return `${names[0]}、${names[1]} 等${names.length}项`
}

/*
 * ★ 预算结转已删除（用户要求）★
 *   之前这里有 monthlyBudgetExpenseMap / totalBudgetMonthlyAvailability /
 *   totalBudgetCarryover 三个函数，专门为「逐月累计结转」
 *   去查起始月到目标月的每月支出。
 *   现在预算不结转：每个月的可用额度就是月预算本身，
 *   因此也不需要去回溯历史月份的支出。
 */

export async function getBudgetUsage(monthKey) {
  const mk = monthKey || toMonthKey()

  const budgets = await query(
    'SELECT * FROM budget WHERE start_month <= ? ORDER BY scope ASC',
    [mk]
  )
  if (budgets.length === 0) return []

  const { passed, total, remain } = monthProgress(mk)

  // ★ 排除标记了「不计入预算」的交易 ★
  //   （一次性大额购物、退款、报销这类不该占预算额度）

  // 总支出
  const totalRow = await queryOne(
    `SELECT COALESCE(SUM(amount_cents),0) AS amt FROM txn
     WHERE deleted_at IS NULL AND type='expense' AND month_key = ?
       AND COALESCE(exclude_from_budget, 0) = 0`,
    [mk]
  )
  const monthExpense = Number(totalRow ? totalRow.amt : 0)

  // 分类支出
  //
  // ★ 必须同时按「一级」和「二级」两个口径算 ★
  //   子预算挂的类别可能是二级、也可能是一级，
  //   如果只用 COALESCE(c.parent_id, c.id) 归并到一级，
  //   那么 key 全是一级 id，拿二级 id 去查永远是 0，
  //   于是「子预算的已用恒为 0」。
  //
  //   所以两套口径都查一遍：
  //     catMapRoot  一级 id -> 该一级下所有交易的合计
  //     catMapLeaf  二级 id -> 该二级自己的交易合计
  const catRows = await query(
    `SELECT COALESCE(c.parent_id, c.id) AS root_id,
            t.category_id AS leaf_id,
            SUM(t.amount_cents) AS amt
     FROM txn t LEFT JOIN category c ON c.id = t.category_id
     WHERE t.deleted_at IS NULL AND t.type='expense' AND t.month_key = ?
       AND COALESCE(t.exclude_from_budget, 0) = 0
     GROUP BY root_id, leaf_id`,
    [mk]
  )
  const catMapRoot = {}
  const catMapLeaf = {}
  catRows.forEach((r) => {
    const amt = Number(r.amt) || 0
    if (r.root_id) catMapRoot[r.root_id] = (catMapRoot[r.root_id] || 0) + amt
    if (r.leaf_id) catMapLeaf[r.leaf_id] = (catMapLeaf[r.leaf_id] || 0) + amt
  })

  /**
   * 某个分类 id（一级或二级）对应的支出合计。
   *
   * ★ 为什么不能简单地「有 leaf 就用 leaf」★
   *   一级分类也可能**直接**挂着交易（比如「其他/杂项」这种没有二级的），
   *   那样 catMapLeaf['一级id'] 也会存在。
   *   如果优先取 leaf，一级预算就只会统计到那几笔直接挂一级的交易，
   *   把它下面所有二级的交易全漏掉 —— 这是写测试时才发现的问题。
   *
   *   正确做法：先判断这个 id 是不是「一级分类」。
   *   是一级 -> 用 root 口径（含所有子孙）；是二级 -> 用 leaf 口径（只算自己）
   *
   *   parentIds 是从 GROUP BY 结果里收集的：只要有一行 root_id === leaf_id，
   *   说明这个 id 自己就是根（没有 parent）。
   */
  const parentIds = new Set()
  catRows.forEach((r) => {
    if (r.root_id && r.root_id === r.leaf_id) parentIds.add(r.root_id)
  })

  const usedOf = (catId) => {
    if (!catId) return 0
    if (parentIds.has(catId)) return catMapRoot[catId] || 0
    return catMapLeaf[catId] !== undefined
      ? catMapLeaf[catId]
      : (catMapRoot[catId] || 0)
  }

  const catInfo = await loadBudgetCategories(budgets)

  return budgets.map((b) => {
    const monthly = Number(b.amount_cents) || 0
    const cats = catInfo[b.id] || []
    const isTotal = b.scope === 'total'

    /*
     * ★ 本月可用额度 = 月预算额度（不再有结转）★
     *   之前这里分了 limit（含结转）和 baseLimit（不含结转）两个值，
     *   现在结转删了，两者恒等。baseLimit 保留下来是为了不改各处调用方，
     *   但它不再承担「不含结转」这个语义。
     */
    const baseLimit = monthly
    const limit = monthly

    // 子预算的「已用」= 它挂的所有类别的支出之和。
    // （api/budget.js 保证不会同时挂一级和它自己的二级，所以不会重复计算。）
    const used = isTotal
      ? monthExpense
      : cats.reduce((sum, c) => sum + usedOf(c.id), 0)

    const pct = limit > 0 ? Math.round((used / limit) * 1000) / 10 : 0
    const remaining = limit - used
    /*
     * ★ 日均可用：保留「分」的精度，不做整数四舍五入 ★
     *   原来 Math.round(...) 会把结果取整到「元」级别的分，
     *   前端再 toFixed(2) 也只可能显示 xxx.00。
     *   现在只对「分」保留两位小数的除数精度（除以剩余天数后仍有小数），
     *   前端按 0.00 展示就是真实值。
     */
    const dailyAvailable = remain > 0
      ? Math.max(Math.round((remaining / remain) * 100) / 100, 0)
      : 0

    return {
      id: b.id,
      scope: b.scope,
      categoryId: b.category_id,
      categoryIds: cats.map((c) => c.id),
      categoryNames: cats.map((c) => c.name),
      name: budgetDisplayName(b, cats),
      icon: isTotal ? 'chart' : ((cats[0] && cats[0].icon) || 'more'),
      /* 详情页汇总图标用：子预算取第一个分类的颜色；月预算固定账本蓝 */
      color: isTotal ? '#1989FA' : ((cats[0] && cats[0].color) || '#969799'),
      limit,
      baseLimit,
      monthly,
      used,
      remaining,
      percent: pct,
      over: used > limit,
      dailyAvailable,
      remainDays: remain,
      totalDays: total,
      passedDays: passed
    }
  })
}

/**
 * 区间预算口径下的「候选月份」—— 某预算只可能在这些月份里生效。
 * 具体生效月份还要再按 budget.start_month 过滤。
 */
async function budgetCandidateMonths(kind, e) {
  if (kind === 'day') {
    const mk = e.monthKey || (e.startDay ? e.startDay.slice(0, 7) : '')
    return mk ? [mk] : []
  }
  if (kind === 'month') return e.monthKey ? [e.monthKey] : []
  if (kind === 'year') {
    const year = Number(e.startDay.slice(0, 4)) || 0
    return year ? monthListOfYear(year) : []
  }
  if (kind === 'custom') {
    if (!e.startDay || !e.endDay) return []
    return monthRangeList(e.startDay.slice(0, 7), e.endDay.slice(0, 7))
  }
  // 全部（不限时间）：最早有交易的月份 ~ 今天
  const row = await queryOne(`SELECT MIN(t.occurred_day) AS d FROM txn t WHERE t.deleted_at IS NULL`)
  const first = row && row.d ? String(row.d) : ''
  const todayMonth = toMonthKey()
  if (!first) return [todayMonth]
  const firstMonth = first.slice(0, 7)
  if (firstMonth > todayMonth) return [todayMonth]
  return monthRangeList(firstMonth, todayMonth)
}

/** 区间口径下的自然日进度（totalDays / passedDays / remainDays） */
function rangeCalendar(kind, e, firstDay) {
  const today = toDayKey()
  if (kind === 'day') {
    /*
     * 单日区间：总天数就是 1。
     * 旧实现返回的是「该月进度」，日均可用会用整月剩余天数做分母，
     * 一天额度被摊到几十天里，数字完全没有意义。
     */
    const day = e.startDay || e.endDay || toDayKey()
    const passed = today >= day ? 1 : 0
    return { total: 1, passed, remain: Math.max(1 - passed, 0) }
  }
  if (kind === 'year') {
    const year = Number(e.startDay.slice(0, 4)) || 0
    const total = isLeapYear(year) ? 366 : 365
    let passed = 0
    const todayYear = today.slice(0, 4)
    if (todayYear === String(year)) {
      passed = dayDiffInclusive(`${year}-01-01`, today)
    } else if (todayYear > String(year)) {
      // 已经过去的年份：整年都过完了
      passed = total
    }
    // 未来年份：passed 保持 0
    return { total, passed, remain: Math.max(total - passed, 0) }
  }
  if (kind === 'all') {
    if (!firstDay) {
      const mp = monthProgress(toMonthKey())
      return mp
    }
    const total = firstDay > today ? 0 : dayDiffInclusive(firstDay, today)
    return { total, passed: total, remain: 0 }
  }
  // custom
  const total = dayDiffInclusive(e.startDay, e.endDay)
  let passed = 0
  if (today >= e.endDay) passed = total
  else if (today >= e.startDay) passed = dayDiffInclusive(e.startDay, today)
  return { total, passed, remain: Math.max(total - passed, 0) }
}

/**
 * 按任意日期区间的预算使用情况
 *
 *   单月 → 与 getBudgetUsage(monthKey) 完全一致（完整月额度）
 *   单日 → 额度按 1 / 当月天数折算，used 只算这一天
 *   整年 → 额度按月展开且按已过天数折算；used = 生效月支出合计
 *   全部 → 最早有交易的月份 ~ 今天，逐月折算
 *
 * ★ 结转在区间口径下逐月展开 ★
 *   开了结转的月预算，每个月的可用额度都不一样（前面几个月攒下来的），
 *   所以区间额度不能简单「月额度 × 月数」，必须把每个月各自算出来再相加。
 *
 * 生效月份 = 区间月份中 start_month <= 该月的那些月；一个都没有则该预算不返回。
 *
 * @param {{startDay?:string,endDay?:string,monthKey?:string}} range
 */
export async function getBudgetUsageRange(range) {
  const e = expandRange(range)
  const kind = classifyRange(e)

  // 单月：与现有单月口径逐条一致
  if (kind === 'month') return getBudgetUsage(e.monthKey)

  const budgets = await query('SELECT * FROM budget ORDER BY scope ASC')
  if (budgets.length === 0) return []

  const months = await budgetCandidateMonths(kind, e)
  if (months.length === 0) return []

  const scope = rangeScope(range)

  // 区间内的月度支出（总支出 + 分类支出）
  // ★ 排除标记了「不计入预算」的交易 ★
  //
  // ★ 一级 / 二级两套口径都要留 ★
  //   子预算挂的类别可能是二级：只按 COALESCE(parent_id, id) 归并到一级的话，
  //   拿二级 id 去查永远是 0 —— 子预算的「已用」就恒为 0。
  const monthRows = await query(
    `SELECT t.month_key AS mk,
            COALESCE(c.parent_id, c.id) AS root_id,
            t.category_id AS leaf_id,
            COALESCE(SUM(t.amount_cents),0) AS amt
     FROM txn t LEFT JOIN category c ON c.id = t.category_id
     WHERE t.deleted_at IS NULL AND t.type='expense'
       AND COALESCE(t.exclude_from_budget, 0) = 0${withScope('', scope)}
     GROUP BY t.month_key, root_id, leaf_id`,
    scope.params
  )
  const totalByMonth = {}
  const catRootByMonth = {}
  const catLeafByMonth = {}
  monthRows.forEach((r) => {
    const mk = r.mk
    const amt = Number(r.amt) || 0
    totalByMonth[mk] = (totalByMonth[mk] || 0) + amt
    if (r.root_id) {
      if (!catRootByMonth[mk]) catRootByMonth[mk] = {}
      catRootByMonth[mk][r.root_id] = (catRootByMonth[mk][r.root_id] || 0) + amt
    }
    if (r.leaf_id) {
      if (!catLeafByMonth[mk]) catLeafByMonth[mk] = {}
      catLeafByMonth[mk][r.leaf_id] = (catLeafByMonth[mk][r.leaf_id] || 0) + amt
    }
  })

  /**
   * 某个月里，某个分类（一级或二级）的支出。
   *
   * ★ 必须区分父子，不能「有 leaf 就用 leaf」★
   *   一级分类也可能直接挂交易（「其他/杂项」这类没有二级的），
   *   那样 leaf 里也有它的 key；优先取 leaf 会把整棵子树漏掉。
   *   判断依据：root_id === leaf_id 说明这个 id 自己是根。
   */
  const parentIds = new Set()
  monthRows.forEach((r) => {
    if (r.root_id && r.root_id === r.leaf_id) parentIds.add(r.root_id)
  })

  const usedOfMonth = (mk, catId) => {
    if (!catId) return 0
    if (parentIds.has(catId)) {
      const root = catRootByMonth[mk]
      return (root && root[catId]) || 0
    }
    const leaf = catLeafByMonth[mk]
    if (leaf && leaf[catId] !== undefined) return leaf[catId]
    const root = catRootByMonth[mk]
    return (root && root[catId]) || 0
  }

  const catInfo = await loadBudgetCategories(budgets)

  // 最早有交易的日期（全部口径下算自然日进度用）
  let firstDay = ''
  if (kind === 'all') {
    const row = await queryOne(`SELECT MIN(t.occurred_day) AS d FROM txn t WHERE t.deleted_at IS NULL`)
    firstDay = row && row.d ? String(row.d) : ''
  }
  const cal = rangeCalendar(kind, e, firstDay)

  /*
   * ★ 区间额度按「已过天数」折算 ★
   *   年度视角 11 月看全年，旧算法拿 1~11 月支出对比
   *   12 个月额度，百分比结构性偏低；单日视角更是拿 1 天支出
   *   对比整月额度。这里按每个月被区间覆盖、且已经过去的天数
   *   折算：完整过去的月份算 1，当前月算「已过天数 / 当月天数」，
   *   单日只算 1 天。
   *
   *   used 仍然由 rangeScope 只统计区间内的支出，两边口径一致。
   */
  const todayKey = toDayKey()
  const rangeStart = e.startDay || firstDay || ''
  const rangeEnd = e.endDay || todayKey

  const monthFraction = (mk) => {
    if (!mk) return 0
    const [y, m] = String(mk).split('-').map(Number)
    if (!y || !m) return 0
    const daysInMonth = new Date(y, m, 0).getDate()
    const mStart = `${mk}-01`
    const mEnd = `${mk}-${String(daysInMonth).padStart(2, '0')}`
    const start = rangeStart && rangeStart > mStart ? rangeStart : mStart
    let end = rangeEnd < mEnd ? rangeEnd : mEnd
    // 未来的天数不算「已过额度」
    if (end > todayKey) end = todayKey
    if (start > end) return 0
    return dayDiffInclusive(start, end) / daysInMonth
  }

  const out = []
  for (const b of budgets) {
    const startMonth = b.start_month || ''
    const isTotal = b.scope === 'total'

    // 生效月份 = 区间月份中，预算已经「开始」的那些月。
    // start_month 是「预算从哪个月开始生效」，
    // 所以 2025-06 建的预算在 2026 年整年视角下 12 个月全都生效。
    const effective = months.filter((m) => !startMonth || m >= startMonth)
    if (effective.length === 0) continue

    const monthly = Number(b.amount_cents) || 0
    const cats = catInfo[b.id] || []

    /*
     * 额度：月额度 × 生效月份在区间内「已过天数」的折算和。
     *
     *   · 完整过去的月份：1.0
     *   · 当前月：已过天数 / 当月天数
     *   · 单日区间：1 / 当月天数
     *   · 未来月份：0
     *
     * baseLimit 仍是未折算的「月额度 × 生效月数」，
     * 给子预算分配校验用（那个口径必须看完整月额度）。
     */
    let units = 0
    for (const m of effective) units += monthFraction(m)
    const limit = Math.round(monthly * units)

    let used = 0
    if (isTotal) {
      for (const m of effective) used += totalByMonth[m] || 0
    } else {
      for (const m of effective) {
        for (const c of cats) used += usedOfMonth(m, c.id)
      }
    }

    const pct = limit > 0 ? Math.round((used / limit) * 1000) / 10 : 0
    const remaining = limit - used

    /*
     * 日均可用 = 剩余额度 / 区间内剩余天数。
     *   cal.remain 是「今天之后还剩几天」（单日区间已过则为 0）；
     *   已过完的区间退化成 1，避免除零，也让「今天还剩多少」可读。
     */
    const denom = cal.remain > 0 ? cal.remain : 1
    // 与 getBudgetUsage 一致：保留「分」的小数精度，供前端按 0.00 展示
    const dailyAvailable = remaining > 0
      ? Math.max(Math.round((remaining / denom) * 100) / 100, 0)
      : 0

    out.push({
      id: b.id,
      scope: b.scope,
      categoryId: b.category_id,
      categoryIds: cats.map((c) => c.id),
      categoryNames: cats.map((c) => c.name),
      name: budgetDisplayName(b, cats),
      icon: isTotal ? 'chart' : ((cats[0] && cats[0].icon) || 'more'),
      /* 详情页汇总图标用：子预算取第一个分类的颜色；月预算固定账本蓝 */
      color: isTotal ? '#1989FA' : ((cats[0] && cats[0].color) || '#969799'),
      limit,
      baseLimit: monthly * effective.length,
      monthly,
      used,
      remaining,
      percent: pct,
      over: used > limit,
      dailyAvailable,
      remainDays: cal.remain,
      totalDays: cal.total,
      passedDays: cal.passed
    })
  }
  return out
}

/* ---------------------------------------------------- AI 用的紧凑摘要 */

/**
 * 把支出 / 收入两套标签统计合并成一份「标签概况」。
 *
 * ★ 为什么要把两边合并 ★
 *   用户问「标签数据」时可能同时关心某个标签花了多少、赚了多少；
 *   只给当前 metric 的一边，模型会缺一半信息。
 *   合并后按「收支总额」排序，模型能看到最活跃的标签。
 *
 * ★ 为什么还要 tagCount ★
 *   tags 最多只带 20 个；tagCount 是区间内有收支金额的标签总数。
 *   模型据此知道「还有标签没列出来」，不会把前 20 个当成全部。
 *
 * @param {Array} expenseRows getTagStatsRange(range, 'expense')
 * @param {Array} incomeRows  getTagStatsRange(range, 'income')
 * @param {number} limit      tags 最多返回多少个（默认 20）
 * @returns {{tagCount:number, tags:Array<{name:string,expense:number,income:number,balance:number,count:number}>}}
 */
export function buildTagOverview(expenseRows, incomeRows, limit = 20) {
  const map = new Map()

  const addRows = (rows, field) => {
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!row) continue
      const key = row.id || row.name
      if (!key) continue
      let item = map.get(key)
      if (!item) {
        item = { name: row.name || '未命名', expense_cents: 0, income_cents: 0, count: 0 }
        map.set(key, item)
      }
      item[field] += Number(row.amount) || 0
      item.count += Number(row.count) || 0
    }
  }

  addRows(expenseRows, 'expense_cents')
  addRows(incomeRows, 'income_cents')

  const all = Array.from(map.values())
    .filter((t) => t.expense_cents > 0 || t.income_cents > 0)
    .sort((a, b) => (b.expense_cents + b.income_cents) - (a.expense_cents + a.income_cents))

  const max = Math.max(1, Number(limit) || 20)
  return {
    tagCount: all.length,
    tags: all.slice(0, max).map((t) => ({
      name: t.name,
      expense: Math.round(t.expense_cents / 100),
      income: Math.round(t.income_cents / 100),
      balance: Math.round((t.income_cents - t.expense_cents) / 100),
      count: t.count
    }))
  }
}

/**
 * 全部标签的概况（不按时间区间过滤）。
 *
 * 数据来源是 api/tag.js 的 listTags(true)：
 *   txn_count 含全部未删除流水；expense/income 只算 exclude_from_stats = 0 的金额。
 * 这里按「使用笔数」取前 N 个，并给出总数 / 已用数 / 归档数，
 * 让 AI 能回答「我有多少个标签」「哪些标签用得最多」这类问题。
 *
 * @param {Array} tags listTags(true) 的结果
 * @param {number} limit
 */
export function buildAllTimeTagOverview(tags, limit = 20) {
  const list = Array.isArray(tags) ? tags : []
  const active = list.filter((t) => {
    return Number(t.txn_count) > 0 || Number(t.income_cents) > 0 || Number(t.expense_cents) > 0
  })
  const sorted = active.slice().sort((a, b) => {
    const byCount = (Number(b.txn_count) || 0) - (Number(a.txn_count) || 0)
    if (byCount !== 0) return byCount
    return Math.abs(Number(b.balance_cents) || 0) - Math.abs(Number(a.balance_cents) || 0)
  })
  const max = Math.max(1, Number(limit) || 20)
  return {
    total: list.length,
    used: active.length,
    archived: list.filter((t) => !!t.archived).length,
    tags: sorted.slice(0, max).map((t) => ({
      name: t.name,
      count: Number(t.txn_count) || 0,
      expense: Math.round((Number(t.expense_cents) || 0) / 100),
      income: Math.round((Number(t.income_cents) || 0) / 100),
      balance: Math.round((Number(t.balance_cents) || 0) / 100),
      lastDay: t.last_day || ''
    }))
  }
}

/**
 * 给大模型的紧凑数据包。
 * 关键：不传原始明细，只传聚合结果，Token 少一个数量级且结论更准。
 */
export async function getAiSummary(monthKey) {
  const mk = monthKey || toMonthKey()

  const [overview, comparison, cats, accounts, averages, top, budgets] = await Promise.all([
    getOverview(mk),
    getMonthComparison(mk),
    getCategoryStats(mk, 'expense'),
    getAccountStats(mk, 'expense'),
    getAverages(mk),
    getTopExpenses(mk, 5),
    getBudgetUsage(mk)
  ])

  return {
    month: mk,
    expense: Math.round(overview.monthExpense / 100),
    income: Math.round(overview.monthIncome / 100),
    balance: Math.round(overview.monthBalance / 100),
    expenseChangePct: comparison.expenseChangePct,
    categories: cats.slice(0, 6).map((c) => ({ name: c.name, amount: Math.round(c.amount / 100) })),
    accounts: accounts.slice(0, 4).map((a) => ({ name: a.name, amount: Math.round(a.amount / 100) })),
    avgPerDay: Math.round(averages.avgPerDay / 100),
    avgPerTxn: Math.round(averages.avgPerTxn / 100),
    txnCount: averages.count,
    top: top.map((t) => ({ amount: Math.round(t.amount_cents / 100), cat: t.category_name, note: t.note })),
    budgets: budgets.map((b) => ({ name: b.name, percent: b.percent, over: b.over }))
  }
}

/**
 * 任意区间的紧凑摘要（金额单位统一为「元」）
 *
 * ★ 2026-12 扩展 ★
 *   · topExpense / topIncome：支出、收入各自最高的几笔（带日期、分类、账户）
 *   · tags / tagCount：本次区间的标签收支概况（最多 20 个）
 *   · tagOverview：全部标签的概况（总数 / 已用 / 归档 / 使用最多的标签）
 *   · top 仍然保留为「当前收支口径」的 Top N，兼容旧提示词
 *
 * @param {{startDay?:string,endDay?:string,monthKey?:string}} range
 * @param {string} label 可选，展示文案；缺省时按区间推导（格式同 selectionLabel）
 * @param {'expense'|'income'} type 当前问题的主口径
 * @returns {Promise<{label:string,expense:number,income:number,balance:number,
 *   categories:Array<{name:string,amount:number}>,accounts:Array<{name:string,amount:number}>,
 *   avgPerDay:number,avgPerTxn:number,txnCount:number,
 *   top:Array<object>,topExpense:Array<object>,topIncome:Array<object>,
 *   tagCount:number,tags:Array<{name:string,expense:number,income:number,balance:number,count:number}>,
 *   tagOverview:Object,budgets:Array<{name:string,percent:number,over:boolean}>}>}
 */
export async function getAiSummaryRange(range, label = '', type = 'expense') {
  const metric = type === 'income' ? 'income' : 'expense'
  const [
    overview, cats, accounts, averages,
    topExpense, topIncome, tagExpense, tagIncome, budgets, allTags
  ] = await Promise.all([
    getOverviewRange(range),
    getCategoryStatsRange(range, metric),
    getAccountStatsRange(range, metric),
    getAveragesRange(range, metric),
    getTopExpensesRange(range, 5),
    // 收入 Top N 也要有：用户会问「这个月收入最高的几笔是什么」
    getTopIncomeRange(range, 5),
    getTagStatsRange(range, 'expense'),
    getTagStatsRange(range, 'income'),
    getBudgetUsageRange(range),
    // 全量标签概况（不带区间）；listTags 自己会按最近使用排序
    listTags(true)
  ])

  const mapTop = (rows) => (Array.isArray(rows) ? rows : []).map((t) => ({
    amount: Math.round((Number(t.amount_cents) || 0) / 100),
    cat: t.category_name || '未分类',
    account: t.account_name || '',
    note: t.note || '',
    day: t.occurred_day || ''
  }))
  const topExpenseRows = mapTop(topExpense)
  const topIncomeRows = mapTop(topIncome)
  const tagOverview = buildTagOverview(tagExpense, tagIncome, 20)

  return {
    label: label || rangeLabel(range),
    expense: Math.round(overview.expense / 100),
    income: Math.round(overview.income / 100),
    balance: Math.round(overview.balance / 100),
    categories: cats.slice(0, 6).map((c) => ({ name: c.name, amount: Math.round(c.amount / 100) })),
    accounts: accounts.slice(0, 4).map((a) => ({ name: a.name, amount: Math.round(a.amount / 100) })),
    avgPerDay: Math.round(averages.avgPerDay / 100),
    avgPerTxn: Math.round(averages.avgPerTxn / 100),
    txnCount: averages.count,
    // 当前口径的 Top N：问收入时默认就是收入最高，问支出时是支出最高
    top: metric === 'income' ? topIncomeRows : topExpenseRows,
    topExpense: topExpenseRows,
    topIncome: topIncomeRows,
    tagCount: tagOverview.tagCount,
    tags: tagOverview.tags,
    tagOverview: buildAllTimeTagOverview(allTags, 20),
    budgets: budgets.map((b) => ({ name: b.name, percent: b.percent, over: b.over }))
  }
}
