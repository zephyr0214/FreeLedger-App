/**
 * 流水余额快照：普通余额变动要刷新整条时间线，直接改余额除外
 *
 *   node scripts/test-balance-refresh.mjs
 *
 * 用户反馈：
 *   改一笔旧流水的金额 / 账户后，同一账户后面每一行显示的还是旧余额。
 *   现在除了「修改当前余额」（setAccountBalanceDirect）这个特例，
 *   其它会改变余额的路径都要重算整条时间线的 balance_after_cents /
 *   to_balance_after_cents。
 *
 * ★ 用真 SQLite 驱动真实 api/account.js ★
 *   快照重算里有 CASE 批量更新、转账双端、结算差额排除，
 *   只有跑真库才能验证语义。
 */

import { DatabaseSync } from 'node:sqlite'
import { SCHEMA_V1, INDEXES_V1, SCHEMA_VERSION } from '../api/db/schema.js'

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

/* ------------------------------------------------- 真的 SQLite + 假 plus */

function makeFakePlus() {
  const db = new DatabaseSync(':memory:')

  // 直接用项目真实 schema 建表，避免手写漏列
  for (const sql of SCHEMA_V1) {
    db.exec(sql)
  }
  for (const sql of INDEXES_V1) {
    try { db.exec(sql) } catch (e) {}
  }
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)

  const fake = {
    sqlite: {
      openDatabase: ({ success }) => success && success(),
      closeDatabase: ({ success }) => success && success(),
      selectSql: ({ sql, success, fail: onFail }) => {
        try {
          success && success(db.prepare(sql).all())
        } catch (e) {
          onFail && onFail({ message: e.message })
        }
      },
      executeSql: ({ sql, success, fail: onFail }) => {
        try {
          db.exec(sql)
          success && success()
        } catch (e) {
          onFail && onFail({ message: e.message })
        }
      },
      transaction: ({ operation, success, fail: onFail }) => {
        try {
          if (operation === 'begin') db.exec('BEGIN')
          else if (operation === 'commit') db.exec('COMMIT')
          else if (operation === 'rollback') db.exec('ROLLBACK')
          success && success()
        } catch (e) {
          onFail && onFail({ message: e.message })
        }
      }
    }
  }

  return { fake, db }
}

function insertAccount(db, id, initial) {
  const now = Date.now()
  db.prepare(
    `INSERT INTO account (id, name, type, initial_balance_cents, balance_cents,
       include_in_total, sort, archived, created_at, updated_at)
     VALUES (?,?,?,?,?,1,0,0,?,?)`
  ).run(id, id, 'debit', initial, initial, now, now)
}

function insertTxn(db, { id, type, amount, account, to = null, at }) {
  const day = new Date(at).toISOString().slice(0, 10)
  db.prepare(
    `INSERT INTO txn (id, type, amount_cents, account_id, to_account_id,
       occurred_at, occurred_day, month_key, year_key, tz_offset,
       created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,480,?,?)`
  ).run(id, type, amount, account, to, at, day, day.slice(0, 7), day.slice(0, 4), at, at)
}

function snapshots(db) {
  const rows = db.prepare(
    'SELECT id, balance_after_cents, to_balance_after_cents FROM txn ORDER BY id'
  ).all()
  return Object.fromEntries(rows.map((r) => [r.id, [r.balance_after_cents, r.to_balance_after_cents]]))
}

/* ------------------------------------------------- 场景 */

const { fake, db } = makeFakePlus()
insertAccount(db, 'acc_a', 100000)
insertAccount(db, 'acc_b', 50000)

const t = (d) => new Date(`2026-01-${String(d).padStart(2, '0')}T10:00:00`).getTime()
insertTxn(db, { id: 't1', type: 'income', amount: 20000, account: 'acc_a', at: t(1) })
insertTxn(db, { id: 't2', type: 'expense', amount: 5000, account: 'acc_a', at: t(2) })
insertTxn(db, { id: 't3', type: 'transfer', amount: 25000, account: 'acc_a', to: 'acc_b', at: t(3) })
insertTxn(db, { id: 't4', type: 'income', amount: 10000, account: 'acc_b', at: t(4) })

globalThis.plus = fake
const mod = await import('../api/account.js')

await new Promise((resolve, reject) => {
  mod.refreshBalanceSnapshots('acc_a').then(resolve).catch(reject)
})
await mod.refreshBalanceSnapshots('acc_b')

console.log('=== 初始整条时间线 ===')

{
  const s = snapshots(db)
  check('t1 收入后 A 余额', s.t1[0], 120000)
  check('t2 支出后 A 余额', s.t2[0], 115000)
  check('t3 转出后 A 余额', s.t3[0], 90000)
  check('t3 转入后 B 余额', s.t3[1], 75000)
  check('t4 B 收入后余额', s.t4[0], 85000)
  check('普通收入没有转入端快照', s.t4[1], null)
}

console.log('=== 追加流水：刷新后所有行的余额都更新 ===')

{
  insertTxn(db, { id: 't5', type: 'expense', amount: 1000, account: 'acc_a', at: t(5) })
  await mod.refreshBalanceSnapshots('acc_a')
  const s = snapshots(db)
  check('新流水 t5 余额', s.t5[0], 89000)
}

console.log('=== 修改旧流水金额：后续行跟着变 ===')

{
  db.prepare('UPDATE txn SET amount_cents = 8000 WHERE id = ?').run('t2')
  await mod.refreshBalanceSnapshots('acc_a')
  const s = snapshots(db)
  check('t2 支出后余额', s.t2[0], 112000)
  check('t3 转出后余额', s.t3[0], 87000)
  check('t5 余额', s.t5[0], 86000)
}

console.log('=== 直接把余额改成目标值：整条时间线也重算 ===')

{
  await mod.setAccountBalanceDirect('acc_a', 999999)
  const s = snapshots(db)
  // 新的期初 = 999999 + 34000（支出/转出）- 20000（收入）= 1013999
  check('t1 余额跟着新期初', s.t1[0], 1033999)
  check('t2 余额跟着新期初', s.t2[0], 1025999)
  check('t3 余额跟着新期初', s.t3[0], 1000999)
  check('t5 余额等于目标值', s.t5[0], 999999)

  const acc = db.prepare('SELECT balance_cents FROM account WHERE id = ?').get('acc_a')
  check('账户当前余额已改成目标值', acc.balance_cents, 999999)
}

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`)
if (fail > 0) process.exit(1)
