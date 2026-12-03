/**
 * 多选 / 分隔线 / 统计跳转 的回归测试
 *
 *   node scripts/test-multiselect-dividers.mjs
 *
 * 锁定本轮 5 项改动：
 *   1. 多选编辑标签预选共有标签，按差异增删
 *   2. 详情页最近流水支持多选批量操作
 *   3. 统计页分类 / 账户条目可点击进详情
 *   4. 组合账户徽标在编辑后不再丢失
 *   5. 交易行分隔线统一（内缩 + 淡色 token）
 */

import { readFileSync, existsSync } from 'fs'
import { join, dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import { commonTagIds, tagDiff } from '../utils/tagIntersect.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf-8')

let pass = 0
let fail = 0

function check(name, actual, expected) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a === e) pass++
  else {
    fail++
    console.log(`FAIL  ${name}\n      实际 ${a}\n      期望 ${e}`)
  }
}

/* ------------------------------------------ 1. 共有标签与差异 */

console.log('=== 共有标签（交集）===')

{
  check('全部都有 → 全部保留', commonTagIds([
    { tag_ids: ['a', 'b'] },
    { tag_ids: ['a', 'b'] }
  ]), ['a', 'b'])

  check('只有部分有 → 取交集', commonTagIds([
    { tag_ids: ['a', 'b'] },
    { tag_ids: ['a'] },
    { tag_ids: ['a', 'c'] }
  ]), ['a'])

  check('完全没有交集 → 空', commonTagIds([
    { tag_ids: ['a'] },
    { tag_ids: ['b'] }
  ]), [])

  check('单笔 → 它自己的标签', commonTagIds([{ tag_ids: ['a', 'b'] }]), ['a', 'b'])
  check('空列表 → 空', commonTagIds([]), [])
  check('缺字段也不报错', commonTagIds([{}, { tag_ids: ['a'] }]), [])
}

console.log('=== 差异（只增删用户真正改动的部分）===')

{
  const d = tagDiff(['a'], ['a', 'b'])
  check('新增一个：不加 a、只加 b', d, { added: ['b'], removed: [] })

  const d2 = tagDiff(['a', 'b'], ['a'])
  check('取消一个：只删 b', d2, { added: [], removed: ['b'] })

  const d3 = tagDiff(['a'], ['a'])
  check('没改动 → 空差异', d3, { added: [], removed: [] })
}

/* ------------------------------------------ 2. 页面接线 */

console.log('=== 首页 / 全部交易：批量标签走差异 ===')

{
  for (const rel of ['pages/index/index.vue', 'pages/txn/list.vue']) {
    const src = read(rel)
    check(`${rel} 计算共有标签`, /commonTagIds\(/.test(src), true)
    check(`${rel} 用 tagDiff 提交`, /tagDiff\(/.test(src), true)
    check(`${rel} 打开面板时回显共有标签`, /tagSheetIds\.value = tagSheetCommon\.value/.test(src), true)
  }
}

console.log('=== 详情页最近流水：多选批量 ===')

{
  const comp = read('components/RecentTxnList.vue')
  check('组件内有选择态', /const selectMode = ref\(false\)/.test(comp), true)
  check('长按进入多选', /createRowPressController\(\{ onLongPress: enterSelect \}\)/.test(comp), true)
  check('复用批量操作条', /<TxnBatchBar/.test(comp), true)
  check('复用标签面板', /<TxnTagSheet/.test(comp), true)
  check('批量删除走 batchDeleteTransactions', /batchDeleteTransactions\(/.test(comp), true)
  check('操作后通知页面刷新', /emit\('changed'\)/.test(comp), true)

  const pages = [
    'pages/account/detail.vue',
    'pages/settings/tag-detail.vue',
    'pages/settings/category-detail.vue',
    'pages/settings/budget-detail.vue',
    'pages/settings/cycle-detail.vue'
  ]
  for (const rel of pages) {
    const src = read(rel)
    check(`${rel} 接了 @changed`, /@changed="load"/.test(src), true)
    check(`${rel} 暴露了 load`, /goBack, load|goBack, load/.test(src), true)
  }
}

/* ------------------------------------------ 3. 统计页跳转 */

console.log('=== 统计：分类 / 账户条目可点击 ===')

{
  const stats = read('pages/stats/index.vue')
  check('分类行有箭头', /class="rank-arrow"/.test(stats), true)
  check('分类行整行可点', /@click="goCategoryTxns\(cat\)"/.test(stats), true)
  check('跳全部交易而不是分类详情', /\/pages\/txn\/list/.test(stats), true)
  check('不再跳分类详情', /\/pages\/settings\/category-detail\?id=/.test(stats), false)
  check('账户行整行可点', /@click="goAccountTxns\(acc\)"/.test(stats), true)
  check('不再跳账户详情', /\/pages\/account\/detail\?id=/.test(stats), false)
  check('分类筛选带 categoryId', /categoryId: cat\.id/.test(stats), true)
  check('账户筛选带 accountId', /accountId: acc\.id/.test(stats), true)
  check('携带收支方向', /categoryStatType\.value|accountStatType\.value/.test(stats), true)
  check('账户类别视图不跳', /accountViewMode\.value !== 'account'/.test(stats), true)
  check('账户类别视图不显示箭头', /v-if="accountViewMode === 'account'" class="rank-arrow"/.test(stats), true)
}

/* ------------------------------------------ 4. 组合账户标记 */

console.log('=== 编辑流水不丢组合账户标记 ===')

{
  const txn = read('api/transaction.js')
  check(
    '账户没变时沿用旧 via_combo_id',
    /finalAccountId === existing\.account_id \? \(existing\.via_combo_id \|\| null\)/.test(txn),
    true
  )
  check('UPDATE 用计算后的 viaComboId', /now,\s*\n\s*viaComboId,/.test(txn), true)
}

/* ------------------------------------------ 5. 分隔线统一 */

console.log('=== 交易行分隔线 ===')

{
  const theme = read('utils/theme.js')
  check('浅色有 --app-divider', /'--app-divider': 'rgba\(0, 0, 0, 0\.06\)'/.test(theme), true)
  check('深色有 --app-divider', /'--app-divider': 'rgba\(255, 255, 255, 0\.08\)'/.test(theme), true)

  const lists = [
    'pages/index/index.vue',
    'pages/txn/list.vue',
    'components/RecentTxnList.vue'
  ]
  for (const rel of lists) {
    const src = read(rel)
    check(`${rel} 用 --app-divider`, /background-color: var\(--app-divider\)/.test(src), true)
    check(`${rel} 分隔线左右内缩`, /left: 24rpx[\s\S]{0,80}?right: 24rpx/.test(src), true)
    check(`${rel} 不再整行 --app-line 边框`, /border-bottom: 1px solid var\(--app-line\)/.test(src), false)
  }

  check('借款页也用淡色分隔线', /border-top: 1px solid var\(--app-divider\)/.test(read('pages/loan/manage.vue')), true)
  check('报销页也用淡色分隔线', /background-color: var\(--app-divider\)/.test(read('pages/loan/reimburse.vue')), true)
}

console.log('=== 流水余额快照（v26）===')

{
  const schema = read('api/db/schema.js')
  check('SCHEMA_VERSION 到 26', /export const SCHEMA_VERSION = 26/.test(schema), true)
  check('txn 表有 balance_after_cents', /balance_after_cents INTEGER/.test(schema), true)
  check('txn 表有 to_balance_after_cents', /to_balance_after_cents INTEGER/.test(schema), true)

  const db = read('api/db/index.js')
  check('迁移链有 v26', /version: 26/.test(db), true)
  check('v26 用 migrateTxnBalanceAfter', /up: migrateTxnBalanceAfter/.test(db), true)
  /*
   * ★ 两列都要加 ★
   *   转账在转出账户显示「转出后余额」、在转入账户显示「转入后余额」，
   *   少一列就会有一端没数字。
   */
  check('迁移列清单包含两列', /'balance_after_cents',\s*\n\s*'to_balance_after_cents'/.test(db), true)
  check('迁移循环加列', /ALTER TABLE txn ADD COLUMN \$\{col\} INTEGER/.test(db), true)
  /*
   * ★ 转账两个视角必须分批次写 ★
   *   batchOut 写 balance_after_cents，batchIn 写 to_balance_after_cents；
   *   混在一个 batch 里 CASE 只能带一个列名，另一端会漏写或写错列。
   */
  check('迁移按列分两个批次', /let batchOut = \[\]\s*\n\s*let batchIn = \[\]/.test(db), true)
  check('转出方写 balance_after_cents',
    /flush\('balance_after_cents', batchOut\)/.test(db), true)
  check('转入方写 to_balance_after_cents',
    /flush\('to_balance_after_cents', batchIn\)/.test(db), true)
  check('转入方只处理 transfer', /r\.to_account_id === acc\.id && r\.type === 'transfer'/.test(db), true)
  /*
   * ★ 真机踩过的半迁移库 ★
   *   版本号已是 26、但只加了第一列 —— 迁移不会再跑。
   *   开库时必须做一次列自检，缺列就重跑 v26 回填。
   */
  check('有开库列自检', /async function ensureTxnBalanceColumns/.test(db), true)
  check(
    '迁移结束后调用自检',
    /await ensureTxnBalanceColumns\(\)[\s\S]{0,80}?await ensureCycleColumns\(\)\s*\n\}/.test(db),
    true
  )
  check('自检缺列时重跑 v26', /await migrateTxnBalanceAfter\(\)/.test(db), true)

  const txn = read('api/transaction.js')
  check('创建后刷新整条时间线', /await refreshBalanceSnapshots\(finalAccountId\)/.test(txn), true)
  check('转账转入端也刷新', /refreshBalanceSnapshots\(input\.to_account_id\)/.test(txn), true)
  check('编辑后逐账户刷新', /await refreshBalanceSnapshots\(accId\)/.test(txn), true)
  check('删除后刷新', /refreshBalanceSnapshots\(existing\.account_id\)/.test(txn), true)
  check('恢复后刷新', /refreshBalanceSnapshots\(accId\)/.test(txn), true)
  check('normalize 输出余额字段', /balance_after_cents:/.test(txn), true)
  check('normalize 输出转入端余额', /to_balance_after_cents:/.test(txn), true)

  const account = read('api/account.js')
  check('账户层提供刷新函数', /export async function refreshBalanceSnapshots/.test(account), true)
  check('刷新转出端列', /flushSnapshotColumn\('balance_after_cents'/.test(account), true)
  check('刷新转入端列', /flushSnapshotColumn\('to_balance_after_cents'/.test(account), true)
  check('转账转入端用 to 列',
    /r\.to_account_id === accountId && r\.type === 'transfer'/.test(account), true)
  check('结算差额不计入快照', /notSettlementAdjustmentSql\('t'\)/.test(account), true)
  check('对账后刷新快照', /await refreshBalanceSnapshots\(accountId\)/.test(account), true)
  check('导入重算也刷新快照', /await refreshBalanceSnapshots\(acc\.id\)/.test(account), true)

  /*
   * ★ 直接改余额也要刷新快照（用户最新要求）★
   *   所有会改变账户余额的路径统一处理，不再保留例外。
   */
  const directStart = account.indexOf('export async function setAccountBalanceDirect')
  const directEnd = account.indexOf('export async function recalcBalance', directStart)
  const directBody = directStart >= 0 ? account.slice(directStart, directEnd) : ''
  check('找到直接改余额函数', directBody.length > 0, true)
  check('直接改余额也刷新整条时间线', /await refreshBalanceSnapshots\(accountId\)/.test(directBody), true)

  const reimburse = read('api/reimburse.js')
  check('报销到账刷新快照', /refreshBalanceSnapshots\(input\.accountId\)/.test(reimburse), true)

  const backup = read('api/backup.js')
  check('导入带余额快照', /balance_after_cents/.test(backup), true)
  check('导入带转入端余额快照', /to_balance_after_cents/.test(backup), true)
  check('导入列数与占位符一致（25 列 / 25 问号）',
    /batch_id, balance_after_cents, to_balance_after_cents\)\s*\n\s*VALUES \(\?,/.test(backup), true)

  const money = read('utils/money.js')
  check('余额文案工具存在', /export function formatBalanceLabel/.test(money), true)
  check('余额文案不再带「余额」前缀', /return `余额 /.test(money), false)
  check('有按行类型取余额的工具', /export function formatTxnBalance/.test(money), true)
  check('转账两端用箭头连接', /outLabel && inLabel\) return `\$\{outLabel\} → \$\{inLabel\}`/.test(money), true)
  check('账户视角优先取转入端', /to_balance_after_cents\)\s*\n\s*\}/.test(money), true)

  for (const rel of ['pages/index/index.vue', 'pages/txn/list.vue', 'components/RecentTxnList.vue']) {
    const src = read(rel)
    check(`${rel} 使用 formatTxnBalance`, /formatTxnBalance/.test(src), true)
  }
  check('详情页传入账户视角', /formatTxnBalance\(txn, props\.accountId\)/.test(read('components/RecentTxnList.vue')), true)
  for (const rel of ['pages/index/index.vue', 'pages/txn/list.vue', 'components/RecentTxnList.vue']) {
    check(`${rel} 余额行不换行`, /\.txn-balance \{[\s\S]{0,200}?white-space: nowrap/.test(read(rel)), true)
  }
}

console.log('=== 详情页多选：返回键先取消多选 ===')

{
  const comp = read('components/RecentTxnList.vue')
  check('多选登记弹层栈', /pushLayer\(\(\) => exitSelect\(\), 'recentSelect'\)/.test(comp), true)
  check('退出时摘掉登记', /unregSelectLayer\(\)/.test(comp), true)

  const pages = [
    'pages/account/detail.vue',
    'pages/settings/tag-detail.vue',
    'pages/settings/category-detail.vue',
    'pages/settings/budget-detail.vue',
    'pages/settings/cycle-detail.vue'
  ]
  for (const rel of pages) {
    check(`${rel} 有 onBackPress`, /onBackPress\(\(\) => handleBackPress\(\)\)/.test(read(rel)), true)
  }
}

console.log('=== 首页按日期分块 ===')

{
  const home = read('pages/index/index.vue')
  check('首页每天一张卡片', /class="day-card"/.test(home), true)
  check('首页分组头在卡片外', /class="day-head"/.test(home), true)
  check('首页有金额下方余额行', /class="txn-balance"/.test(home), true)
  check('首页不再保留旧 recent-day 样式', /\.recent-day-head/.test(home), false)
}

/* ------------------------------------------ 文件存在性 */

check('tagIntersect 工具存在', existsSync(join(ROOT, 'utils/tagIntersect.js')), true)

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`)
if (fail > 0) process.exit(1)
