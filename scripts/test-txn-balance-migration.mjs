/**
 * 迁移 v26：流水余额快照（含转账两端）
 *
 *   node scripts/test-txn-balance-migration.mjs
 *
 * ★ 为什么要这个测试 ★
 *   v26 给 txn 加了两列：
 *     balance_after_cents     —— 转出账户在这笔之后的余额
 *     to_balance_after_cents  —— 转入账户在这笔之后的余额
 *   回填是「按账户逐笔累计」，一笔转账会同时出现在转出方和转入方的账户循环里。
 *   早期写法把两个视角混进同一个批次，结果转入方覆盖了转出方
 *   （转出账户的余额变成了转入账户的数）。这个测试用真 SQLite 把两边都钉住。
 *
 * ★ 用真库而不是字符串断言 ★
 *   回填代码里有 bindParams、CASE 批量更新、SQL 子查询，
 *   只有跑真 SQLite 才能验证语义。
 */

import { DatabaseSync } from 'node:sqlite'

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

function makeFakePlus(opts = {}) {
  const db = new DatabaseSync(':memory:')

  db.exec(`CREATE TABLE account (
    id                    TEXT PRIMARY KEY,
    initial_balance_cents INTEGER NOT NULL DEFAULT 0,
    deleted_at            INTEGER
  )`)

  db.exec(`CREATE TABLE category (
    id        TEXT PRIMARY KEY,
    parent_id TEXT,
    name      TEXT NOT NULL
  )`)

  /*
   * txn 表默认按 v25 结构造：**两列都没有**。
   * opts.hasBalanceColumn = true 时模拟「跑过前一版 v26、
   * 只加了 balance_after_cents」的半成品库（真机踩过的坑）。
   */
  const balanceCol = opts.hasBalanceColumn ? ',\n    balance_after_cents INTEGER' : ''
  db.exec(`CREATE TABLE txn (
    id            TEXT PRIMARY KEY,
    type          TEXT    NOT NULL,
    amount_cents  INTEGER NOT NULL,
    account_id    TEXT    NOT NULL,
    to_account_id TEXT,
    category_id   TEXT,
    occurred_at   INTEGER NOT NULL,
    created_at    INTEGER NOT NULL,
    deleted_at    INTEGER${balanceCol}
  )`)

  db.exec(`PRAGMA user_version = ${opts.userVersion === undefined ? 25 : opts.userVersion}`)

  const fake = {
    sqlite: {
      openDatabase: ({ success }) => { success && success() },
      closeDatabase: ({ success }) => { success && success() },
      selectSql: ({ sql, success, fail: onFail }) => {
        try {
          if (sql.indexOf('PRAGMA user_version') !== -1) {
            const rows = db.prepare('PRAGMA user_version').all()
            success && success(rows.map((r) => ({ user_version: r.user_version })))
            return
          }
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
  db.prepare('INSERT INTO account (id, initial_balance_cents, deleted_at) VALUES (?,?,NULL)').run(id, initial)
}

function insertCat(db, id, parent_id, name) {
  db.prepare('INSERT INTO category (id, parent_id, name) VALUES (?,?,?)').run(id, parent_id, name)
}

function insertTxn(db, { id, type, amount, account, to = null, category = null, at }) {
  db.prepare(
    `INSERT INTO txn (id, type, amount_cents, account_id, to_account_id, category_id, occurred_at, created_at, deleted_at)
     VALUES (?,?,?,?,?,?,?,?,NULL)`
  ).run(id, type, amount, account, to, category, at, at)
}

/* ------------------------------------------------- 场景 */

const { fake, db } = makeFakePlus()

insertAccount(db, 'acc_a', 100000)
insertAccount(db, 'acc_b', 50000)

/* 系统分类组 + 报销坏账（结算差额，不计余额） */
insertCat(db, 'grp_sys', null, '系统分类')
insertCat(db, 'cat_bad', 'grp_sys', '报销坏账')
insertCat(db, 'cat_food', null, '餐饮食品')

const day = (d) => new Date(`2026-01-${String(d).padStart(2, '0')}T10:00:00`).getTime()

insertTxn(db, { id: 't1', type: 'income', amount: 20000, account: 'acc_a', at: day(1) })
insertTxn(db, { id: 't2', type: 'expense', amount: 5000, account: 'acc_a', category: 'cat_food', at: day(2) })
insertTxn(db, { id: 't3', type: 'transfer', amount: 25000, account: 'acc_a', to: 'acc_b', at: day(3) })
insertTxn(db, { id: 't4', type: 'expense', amount: 999, account: 'acc_a', category: 'cat_bad', at: day(4) })
insertTxn(db, { id: 't5', type: 'income', amount: 10000, account: 'acc_b', at: day(5) })

const mod = await import('../api/db/index.js')
globalThis.plus = fake

const result = await Promise.race([
  mod.openDb().then(() => 'OPENED').catch((e) => 'ERROR:' + e.message),
  new Promise((r) => setTimeout(() => r('TIMEOUT'), 5000))
])
check('迁移没有死锁', result, 'OPENED')

/* ------------------------------------------------- 断言 */

console.log('=== 列与版本 ===')

{
  const cols = db.prepare('PRAGMA table_info(txn)').all().map((c) => c.name)
  check('balance_after_cents 已添加', cols.includes('balance_after_cents'), true)
  check('to_balance_after_cents 已添加', cols.includes('to_balance_after_cents'), true)
  check('user_version 推进到 26',
    db.prepare('PRAGMA user_version').get().user_version, 26)
}

console.log('=== 普通流水：按账户累计 ===')

{
  const rows = db.prepare(
    `SELECT id, balance_after_cents, to_balance_after_cents FROM txn ORDER BY id`
  ).all()
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]))

  // 账户 A：100000 期初 + 20000 收入 - 5000 支出 - 25000 转出 = 90000
  check('t1 收入后 A 余额', byId.t1.balance_after_cents, 120000)
  check('t2 支出后 A 余额', byId.t2.balance_after_cents, 115000)
  /*
   * ★ 转账两端分别写 ★
   *   t3 在 A 的循环里是转出（balance_after_cents = 90000）；
   *   在 B 的循环里是转入（to_balance_after_cents = 75000）。
   *   两边必须是各自的数，不能互相覆盖。
   */
  check('t3 转出后 A 余额', byId.t3.balance_after_cents, 90000)
  check('t3 转入后 B 余额', byId.t3.to_balance_after_cents, 75000)

  // 账户 B：50000 期初 + 25000 转入 + 10000 收入 = 85000
  check('t5 收入后 B 余额', byId.t5.balance_after_cents, 85000)
  check('普通收入没有转入端余额', byId.t5.to_balance_after_cents, null)

  // 结算差额（报销坏账）不计余额，也不该有快照
  check('结算差额没有余额快照', byId.t4.balance_after_cents, null)
}

console.log('=== 转账两列不会互相覆盖（第二步）===')

{
  /*
   * 再直接查一遍：同一行的两列必须同时是「转出后」和「转入后」。
   * 上面的断言已经逐字段查过；这里再把两个数放在一个表达式里对比，
   * 防止以后把两列写成同一个值。
   */
  const t3 = db.prepare(
    'SELECT balance_after_cents, to_balance_after_cents FROM txn WHERE id = ?'
  ).get('t3')
  check('t3 两列不相等（各自账户）', t3.balance_after_cents !== t3.to_balance_after_cents, true)
  check('t3 两列都在', [typeof t3.balance_after_cents, typeof t3.to_balance_after_cents], ['number', 'number'])
}

console.log('=== 版本已是 26、只缺第二列的库：开库自检补齐 ===')

{
  /*
   * ★ 真机 bug ★
   *   v26 开发期间先只加了 balance_after_cents，跑过一次的库
   *   user_version 已经是 26；随后同一版补加 to_balance_after_cents，
   *   版本号不再触发迁移，记账时写快照直接报：
   *     no such column: to_balance_after_cents
   *   现在 migrate() 每次开库都会检查列是否齐全，缺了就重跑 v26 回填。
   */
  const s2 = makeFakePlus({ userVersion: 26, hasBalanceColumn: true })
  insertAccount(s2.db, 'acc_a', 100000)
  insertAccount(s2.db, 'acc_b', 50000)
  insertCat(s2.db, 'grp_sys', null, '系统分类')
  insertCat(s2.db, 'cat_bad', 'grp_sys', '报销坏账')
  insertCat(s2.db, 'cat_food', null, '餐饮食品')
  insertTxn(s2.db, { id: 't1', type: 'income', amount: 20000, account: 'acc_a', at: day(1) })
  insertTxn(s2.db, { id: 't2', type: 'expense', amount: 5000, account: 'acc_a', category: 'cat_food', at: day(2) })
  insertTxn(s2.db, { id: 't3', type: 'transfer', amount: 25000, account: 'acc_a', to: 'acc_b', at: day(3) })
  insertTxn(s2.db, { id: 't5', type: 'income', amount: 10000, account: 'acc_b', at: day(5) })

  globalThis.plus = s2.fake
  const mod2 = await import('../api/db/index.js?v=' + Date.now())
  const r2 = await Promise.race([
    mod2.openDb().then(() => 'OPENED').catch((e) => 'ERROR:' + e.message),
    new Promise((r) => setTimeout(() => r('TIMEOUT'), 5000))
  ])
  check('开库没有死锁', r2, 'OPENED')

  const cols2 = s2.db.prepare('PRAGMA table_info(txn)').all().map((c) => c.name)
  check('第二列已自动补齐', cols2.includes('to_balance_after_cents'), true)
  check('版本仍然停在 26', s2.db.prepare('PRAGMA user_version').get().user_version, 26)

  const t32 = s2.db.prepare(
    'SELECT balance_after_cents, to_balance_after_cents FROM txn WHERE id = ?'
  ).get('t3')
  check('t3 转出端已回填', t32.balance_after_cents, 90000)
  check('t3 转入端已回填', t32.to_balance_after_cents, 75000)
}

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`)
if (fail > 0) process.exit(1)
