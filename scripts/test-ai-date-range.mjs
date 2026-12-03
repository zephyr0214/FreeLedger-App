/**
 * AI 对话的区间解析：把「去年双十一」「最近三个月」变成起止日
 *
 *   node scripts/test-ai-date-range.mjs
 *
 * 背景：
 *   以前对话页只有「带周 → 近 7 天 / 否则本月」两条分支，
 *   问其它区间时模型拿到的仍是本月数据。
 *   现在先解析区间，再按同一区间查总账、趋势和图表。
 */

import { readFileSync } from 'fs'
import { join, dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import { resolveAiDateRange } from '../utils/aiDateRange.js'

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

const today = new Date(2026, 11, 3) // 2026-12-03 周四
const r = (q, d = today) => resolveAiDateRange(q, { today: d })
const span = (q, d) => {
  const x = r(q, d)
  return [x.startDay, x.endDay, x.monthKey]
}

/* ------------------------------------------ 相对区间 */

console.log('=== 相对区间 ===')

check('本月', span('本月花了多少'), ['2026-12-01', '2026-12-31', '2026-12'])
check('本月比上月仍取本月', span('本月支出比上月多还是少'), ['2026-12-01', '2026-12-31', '2026-12'])
check('上个月', span('上个月花了多少'), ['2026-11-01', '2026-11-30', '2026-11'])
check('今天', span('今天花了多少'), ['2026-12-03', '2026-12-03', ''])
check('昨天', span('昨天花了多少'), ['2026-12-02', '2026-12-02', ''])
check('前天', span('前天花了多少'), ['2026-12-01', '2026-12-01', ''])
check('本周', span('这周花了多少'), ['2026-11-30', '2026-12-03', ''])
check('上周', span('上周花了多少'), ['2026-11-23', '2026-11-29', ''])
check('今年', span('今年的结余'), ['2026-01-01', '2026-12-31', ''])
check('去年', span('去年花了多少'), ['2025-01-01', '2025-12-31', ''])
check('前年', span('前年呢'), ['2024-01-01', '2024-12-31', ''])

check('上个月跨年', span('上个月', new Date(2026, 0, 15)), ['2025-12-01', '2025-12-31', '2025-12'])

/* ------------------------------------------ 最近 N */

console.log('=== 最近 N 天 / 周 / 月 ===')

check('最近7天', span('最近7天'), ['2026-11-27', '2026-12-03', ''])
check('近两周', span('近两周'), ['2026-11-20', '2026-12-03', ''])
check('最近30天', span('最近30天'), ['2026-11-04', '2026-12-03', ''])
check('近三个月', span('近三个月哪类花最多'), ['2026-09-04', '2026-12-03', ''])
check('近半年', span('近半年'), ['2026-06-04', '2026-12-03', ''])
check('近一年', span('近一年的支出'), ['2025-12-04', '2026-12-03', ''])
check('近五年', span('近五年的总支出'), ['2021-12-04', '2026-12-03', ''])

/* ------------------------------------------ 绝对日期 */

console.log('=== 绝对日期 / 月份 / 年份 ===')

check('某年某月', span('2025年11月'), ['2025-11-01', '2025-11-30', '2025-11'])
check('ISO 月', span('2025-11 的花费'), ['2025-11-01', '2025-11-30', '2025-11'])
check('某年', span('2025年花了多少'), ['2025-01-01', '2025-12-31', ''])
check('闰年 2 月', span('2024年2月'), ['2024-02-01', '2024-02-29', '2024-02'])
check('单日', span('2025年11月11日'), ['2025-11-11', '2025-11-11', ''])
check('日期区间', span('2025年11月11日到2025年12月31日'), ['2025-11-11', '2025-12-31', ''])
check('ISO 日期区间', span('2025-11-11 至 2025-12-31'), ['2025-11-11', '2025-12-31', ''])
check('月份区间', span('2025年3月到5月'), ['2025-03-01', '2025-05-31', ''])
check('跨年月份区间', span('2024年11月到2025年2月'), ['2024-11-01', '2025-02-28', ''])

check('去年11月', span('去年11月花了多少'), ['2025-11-01', '2025-11-30', '2025-11'])
check('去年3月到5月', span('去年3月到5月'), ['2025-03-01', '2025-05-31', ''])
check('上个月15号', span('上个月15号'), ['2026-11-15', '2026-11-15', ''])
check('无年份日期（今年已过）', span('11月11日'), ['2026-11-11', '2026-11-11', ''])
check('无年份日期（今年未到）', span('12月25日'), ['2025-12-25', '2025-12-25', ''])

/* ------------------------------------------ 季度 / 半年 / 节日 */

console.log('=== 季度 / 半年 / 节日 ===')

check('今年一季度', span('今年一季度'), ['2026-01-01', '2026-03-31', ''])
check('去年下半年', span('去年下半年'), ['2025-07-01', '2025-12-31', ''])
check('2025年Q2', span('2025年Q2'), ['2025-04-01', '2025-06-30', ''])
check('双十一', span('双十一花了多少'), ['2026-11-11', '2026-11-11', ''])
check('去年双十一', span('去年双十一'), ['2025-11-11', '2025-11-11', ''])
check('去年双十一到年底', span('去年双十一到年底餐饮花了多少'), ['2025-11-11', '2025-12-31', ''])

/* ------------------------------------------ 默认 */

console.log('=== 没提时间：保持本月 ===')

{
  const x = r('随便聊聊')
  check('默认本月', [x.startDay, x.endDay, x.monthKey], ['2026-12-01', '2026-12-31', '2026-12'])
  check('默认不是显式区间', x.explicit, false)
}

/* ------------------------------------------ 对话页接线 */

console.log('=== 对话页按解析区间取数 ===')

{
  const chat = read('pages/ai/chat.vue')
  check('引入区间解析', /resolveAiDateRange/.test(chat), true)
  check('不再按「周 / 本月」硬编码分支', /if \(\/周\|七天\|最近7天\|这周\//.test(chat), false)
  check('用区间查摘要', /getAiSummaryRange\(scope, r\.label, metric\)/.test(chat), true)
  check('用区间查趋势', /getDailyTrendRange\(scope\)/.test(chat), true)
  check('用区间查分类细分', /getSubCategoryStatsRange\(scope, metric\)/.test(chat), true)
  check('用区间查环比', /getPeriodComparison\(scope, \{ mode: 'mom', type: metric \}\)/.test(chat), true)
  check('图表跟随同一区间', /ctx\.startDay && ctx\.endDay[\s\S]{0,160}?startDay: ctx\.startDay/.test(chat), true)
  check('问收入时用收入口径', /收入\|赚\|进账\|入账\|收到\|到账/.test(chat), true)

  const prompt = read('api/aiParse.js')
  check('提示词说明实际区间', /本次查询区间：/.test(prompt), true)
  check('提示词禁止默认写本月', /不要默认说成「本月」/.test(prompt), true)
  check('图表标题用实际区间', /title 要用摘要里的 range 开头/.test(prompt), true)
  check('提示趋势分桶单位', /bucket 说明是「按天」还是「按月」/.test(prompt), true)

  const stats = read('api/stats.js')
  check('摘要支持收入口径', /export async function getAiSummaryRange\(range, label = '', type = 'expense'\)/.test(stats), true)
}

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`)
if (fail > 0) process.exit(1)
