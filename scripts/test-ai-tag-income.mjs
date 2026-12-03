/**
 * AI 摘要新增字段的单测 —— 标签概况 / 收入 Top N
 *
 *   node scripts/test-ai-tag-income.mjs
 *
 * 覆盖：
 *   1. buildTagOverview 合并支出 / 收入标签、单位换算、排序、截断
 *   2. getAiSummaryRange 确实查询了收入 Top N 和两类标签统计
 *   3. 提示词知道 topIncome / tags / tagCount 这些字段
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { buildTagOverview, buildAllTimeTagOverview, getTopIncomeRange } from '../api/stats.js'

let pass = 0
let fail = 0

function check(name, actual, expected) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a === e) {
    pass++
  } else {
    fail++
    console.log(`FAIL  ${name}\n      got  ${a}\n      want ${e}`)
  }
}

function ok(name, cond) {
  if (cond) pass++
  else {
    fail++
    console.log(`FAIL  ${name}`)
  }
}

/* ==================================================== 1. 标签概况合并 */

console.log('=== 标签概况 ===')

const expense = [
  { id: 'a', name: '装修', amount: 100000, count: 3 },
  { id: 'b', name: '旅行', amount: 50000, count: 2 },
  { id: 'z', name: '零金额', amount: 0, count: 1 }
]
const income = [
  { id: 'a', name: '装修', amount: 20000, count: 1 },
  { id: 'c', name: '工资', amount: 300000, count: 1 }
]

const merged = buildTagOverview(expense, income, 20)
check('区间用过的标签总数', merged.tagCount, 3)
check('按收支总额排序', merged.tags.map((t) => t.name), ['工资', '装修', '旅行'])
check('同名标签合并成一行', merged.tags[1], {
  name: '装修', expense: 1000, income: 200, balance: -800, count: 4
})
check('纯收入标签', merged.tags[0], {
  name: '工资', expense: 0, income: 3000, balance: 3000, count: 1
})
check('纯支出标签', merged.tags[2], {
  name: '旅行', expense: 500, income: 0, balance: -500, count: 2
})
ok('零金额标签被过滤', !merged.tags.some((t) => t.name === '零金额'))

const limited = buildTagOverview(expense, income, 2)
check('最多只返回 2 个', limited.tags.length, 2)
check('截断后仍报告总数', limited.tagCount, 3)

const empty = buildTagOverview([], undefined, 20)
check('空数据标签数', empty.tagCount, 0)
check('空数据标签列表', empty.tags, [])

/* ------------------------------------------- 全部标签概况（不带区间） */

console.log('\n--- 全部标签概况 ---')

const allTags = [
  {
    name: '工资', txn_count: 10, income_cents: 500000, expense_cents: 0,
    balance_cents: 500000, archived: false, last_day: '2026-11-01'
  },
  {
    name: '装修', txn_count: 5, income_cents: 0, expense_cents: 100000,
    balance_cents: -100000, archived: false, last_day: '2026-12-01'
  },
  {
    name: '旅行', txn_count: 3, income_cents: 20000, expense_cents: 40000,
    balance_cents: -20000, archived: false, last_day: '2026-10-01'
  },
  {
    name: '旧标签', txn_count: 0, income_cents: 0, expense_cents: 0,
    balance_cents: 0, archived: true, last_day: ''
  }
]

const inventory = buildAllTimeTagOverview(allTags, 20)
check('标签总数', inventory.total, 4)
check('用过的标签数', inventory.used, 3)
check('归档标签数', inventory.archived, 1)
check('按使用笔数排序', inventory.tags.map((t) => t.name), ['工资', '装修', '旅行'])
check('概览金额换算', inventory.tags[1], {
  name: '装修', count: 5, expense: 1000, income: 0, balance: -1000, lastDay: '2026-12-01'
})
check('概览截断', buildAllTimeTagOverview(allTags, 2).tags.length, 2)

/* ============================================ 2. 摘要 / 提示词接线 */

console.log('\n=== 摘要与提示词 ===')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const statsSource = readFileSync(resolve(root, 'api/stats.js'), 'utf8')
const promptSource = readFileSync(resolve(root, 'api/aiParse.js'), 'utf8')

ok('新增收入 Top N 接口', statsSource.includes('export async function getTopIncomeRange'))
ok('Top N 查询按 type 参数化', statsSource.includes('t.type = ?'))
ok('摘要同时查收入 Top N', statsSource.includes('getTopIncomeRange(range, 5)'))
ok('摘要查支出标签统计', statsSource.includes("getTagStatsRange(range, 'expense')"))
ok('摘要查收入标签统计', statsSource.includes("getTagStatsRange(range, 'income')"))
ok('摘要返回 topIncome', statsSource.includes('topIncome: topIncomeRows'))
ok('摘要返回 tags', statsSource.includes('tags: tagOverview.tags'))
ok('摘要返回全部标签概况', statsSource.includes('tagOverview: buildAllTimeTagOverview(allTags, 20)'))
ok('摘要读取全部标签', statsSource.includes('listTags(true)'))
ok('提示词说明 topIncome', promptSource.includes('topExpense / topIncome'))
ok('提示词说明 tags 与 tagCount', promptSource.includes('tagCount'))
ok('提示词说明 tagOverview', promptSource.includes('tagOverview'))
ok('提示词提醒不要编造未列出的标签', promptSource.includes('不要编造未列出的标签金额'))

/* =========================================== 3. 收入 Top N 实际查询 */

console.log('\n=== 收入 Top N 查询 ===')

const seenSqls = []
globalThis.plus = {
  sqlite: {
    openDatabase: ({ success }) => success && success(),
    closeDatabase: ({ success }) => success && success(),
    executeSql: ({ success }) => success && success(),
    transaction: ({ success }) => success && success(),
    selectSql: ({ sql, success }) => {
      seenSqls.push(sql)
      // 开库自检：假装已经是最新结构，别跑迁移
      if (/PRAGMA user_version/i.test(sql)) {
        return success([{ user_version: 26 }])
      }
      if (/PRAGMA table_info\(txn\)/i.test(sql)) {
        return success([{ name: 'balance_after_cents' }, { name: 'to_balance_after_cents' }])
      }
      if (/FROM txn_tag/i.test(sql)) return success([])
      return success([{
        id: 't1',
        amount_cents: 100000,
        note: '工资',
        occurred_day: '2026-12-01',
        occurred_at: 1,
        category_name: '工资',
        account_name: '银行卡'
      }])
    }
  }
}

const topIncome = await getTopIncomeRange({ monthKey: '2026-12' }, 5)
delete globalThis.plus

check('收入 Top N 返回行数', topIncome.length, 1)
check('收入 Top N 金额', topIncome[0].amount_cents, 100000)
check('收入 Top N 标签兜底', topIncome[0].tags, [])
ok('查询条件用了 income', seenSqls.some((sql) => /t\.type = 'income'/.test(sql)))
ok('查询条件带了月份', seenSqls.some((sql) => /t\.month_key = '2026-12'/.test(sql)))
ok('查询上限传下去了', seenSqls.some((sql) => /LIMIT 5/i.test(sql)))

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`)
if (fail > 0) process.exit(1)
