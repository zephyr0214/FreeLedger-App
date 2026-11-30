/**
 * AI 速记：微信/支付宝「收到钱但没说用途」默认红包礼金
 *
 *   node scripts/test-ai-gift.mjs
 *
 * 用户需求：
 *   「微信收到 xxx 元没有说用途，默认为（类似）红包的分类」。
 *
 * 两层保障：
 *   1. 提示词里写明这条规则（规则 7b）；
 *   2. 模型没照做时，validateItem 里有一道确定性兜底：
 *      识别到「收款平台 + 收到」且没说用途 → 收入 + 红包礼金。
 */

import { readFileSync } from 'fs'
import { join, dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import { detectGiftIncomeIntent, validateItem } from '../api/aiParse.js'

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

/* ------------------------------------------ 意图识别 */

console.log('=== 收到钱、没说用途 → 红包 ===')

check('微信收到 88', detectGiftIncomeIntent('微信收到 88'), true)
check('支付宝收款 200', detectGiftIncomeIntent('支付宝收款 200'), true)
check('收到一笔转账 500', detectGiftIncomeIntent('收到一笔转账 500'), true)
check('收到红包 100', detectGiftIncomeIntent('收到红包 100'), true)
check('收到妈妈给的红包 200', detectGiftIncomeIntent('收到妈妈给的红包 200'), true)
check('微信到账 66', detectGiftIncomeIntent('微信到账 66'), true)

console.log('=== 说了用途 / 方向不对 → 不套红包 ===')

check('微信收到工资 5000', detectGiftIncomeIntent('微信收到工资 5000'), false)
check('微信收到退款 88', detectGiftIncomeIntent('微信收到退款 88'), false)
check('微信收到姐姐还我的 200', detectGiftIncomeIntent('微信收到姐姐还我的 200'), false)
check('支付宝到账 500 稿费', detectGiftIncomeIntent('支付宝到账 500 稿费'), false)
check('微信付款 200', detectGiftIncomeIntent('微信付款 200'), false)
check('发红包 100', detectGiftIncomeIntent('发红包 100'), false)
check('随便一句话', detectGiftIncomeIntent('今天天气不错'), false)
check('空文本', detectGiftIncomeIntent(''), false)

/* ------------------------------------------ validateItem 兜底 */

const CATS = [
  { id: 'e_other', name: '其他支出', type: 'expense', parent_id: null },
  { id: 'e_food', name: '餐饮食品', type: 'expense', parent_id: null },
  { id: 'g_gift', name: '红包礼金', type: 'income', parent_id: null },
  { id: 'g_salary', name: '工资', type: 'income', parent_id: null },
  { id: 'g_other', name: '其他收入', type: 'income', parent_id: null }
]

const CTX = {
  categories: CATS,
  accounts: [{ id: 'acc_wx', name: '微信' }],
  baseDate: new Date(2026, 10, 30)
}

console.log('=== 模型没给分类 → 挂红包礼金 ===')

{
  const res = validateItem(
    { amount: 88, type: 'income', category: null, account: '微信' },
    { ...CTX, hintText: '微信收到 88' }
  )
  check('校验通过', res.ok, true)
  check('分类是红包礼金', res.item && res.item.category_name, '红包礼金')
  check('分类 id 正确', res.item && res.item.category_id, 'g_gift')
  check('方向是收入', res.item && res.item.type, 'income')
}

console.log('=== 模型只给了「其他收入」→ 改挂红包礼金 ===')

{
  const res = validateItem(
    { amount: 200, type: 'income', category: '其他收入' },
    { ...CTX, hintText: '支付宝收款 200' }
  )
  check('泛类被替换', res.item && res.item.category_name, '红包礼金')
}

console.log('=== 说了用途 → 不抢模型分类 ===')

{
  const res = validateItem(
    { amount: 5000, type: 'income', category: '工资' },
    { ...CTX, hintText: '微信收到工资 5000' }
  )
  check('保留工资', res.item && res.item.category_name, '工资')
}

{
  const res = validateItem(
    { amount: 88, type: 'income', category: null },
    { ...CTX, hintText: '微信收到退款 88' }
  )
  check('退款不套红包', res.item && res.item.category_name, '')
}

console.log('=== 方向纠正：收到 = 收入 ===')

{
  const res = validateItem(
    { amount: 66, type: 'expense', category: null },
    { ...CTX, hintText: '微信收到 66' }
  )
  check('支出被纠正成收入', res.item && res.item.type, 'income')
  check('并挂到红包礼金', res.item && res.item.category_name, '红包礼金')
}

{
  const res = validateItem(
    { amount: 100, type: 'expense', category: null },
    { ...CTX, hintText: '发红包 100' }
  )
  check('发红包仍是支出', res.item && res.item.type, 'expense')
  check('发红包不挂红包礼金', res.item && res.item.category_name, '')
}

/* ------------------------------------------ 提示词静态检查 */

console.log('=== 提示词包含规则 7b ===')

{
  const src = read('api/aiParse.js')
  check('规则编号 7b 存在', /7b\. \*\*/.test(src), true)
  check('提示词写明默认红包礼金', /默认选列表里的「红包礼金」/.test(src), true)
  check('提示词给出「微信收到」例子', /「微信收到 88」/.test(src), true)
  check('有确定性兜底函数', /export function detectGiftIncomeIntent/.test(src), true)
  check('兜底在 validateItem 中调用', /if \(detectGiftIncomeIntent\(intentText\)\)/.test(src), true)
  check('有按名字找红包分类的 helper', /function findGiftIncomeCategory/.test(src), true)
}

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`)
if (fail > 0) process.exit(1)
