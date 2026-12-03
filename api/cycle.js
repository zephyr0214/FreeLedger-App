/**
 * 周期管理 —— 周期性记账规则
 *
 * 一个「周期」是一笔会重复发生的交易模板：
 *   - 每天 / 每周周几 / 每月几号 触发一次
 *   - 类型可以是 支出 / 收入 / 转账
 *   - 每次触发会往 txn 表里记一笔，txn.cycle_id 指向这个周期
 *
 * ★ 不是「自动生成流水」★
 *   周期只是模板；用户点「记一笔」才落一笔（创建周期时会先记第一笔）。
 *   这样用户对「什么时候记、记几次」有完全控制权。
 */

import { query, queryOne, execute, transaction } from './db/index.js'
import { createTransaction, listTransactions } from './transaction.js'
import { getRateForDay } from './exchangeRate.js'
import { getAccount, isComboType } from './account.js'
import { prefixedId } from '../utils/id.js'
import { toDayKey, parseDayKey, clampDayOfMonth, toMonthKey, shiftDay } from '../utils/date.js'

export const CYCLE_RECURRENCES = [
  { key: 'daily', name: '每天' },
  { key: 'weekly', name: '每周' },
  { key: 'biweekly', name: '每两周' },
  { key: 'monthly', name: '每月' },
  { key: 'yearly', name: '每年' },
  { key: 'interval', name: '每间隔天' }
]

/** 周几中文（1=周一 … 7=周日） */
const WEEKDAY_NAMES = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日']

/**
 * 周期标签复用 txn_tag 关联表
 *
 * ★ 为什么不新加 cycle_tag 表 / cycle.tag_ids 列 ★
 *   加表或加列都要走数据库迁移，按项目版本规则会强制升到 1.27.0；
 *   周期标签属于同一版本的补齐功能，先用现有关联表承载。
 *   周期 id 统一以 cyc_ 开头，交易 id 以 txn_ 开头，不会撞主键；
 *   所有标签统计查询都 JOIN txn，孤立的 cyc_ 关联不会影响统计。
 *   备份 / 导入本来就会带走整张 txn_tag，周期标签因此自动保留。
 *   删除标签时 deleteTag 会按 tag_id 一起清掉这些关联。
 */
async function listCycleTagIds(cycleId) {
  const rows = await query(
    `SELECT tt.tag_id
       FROM txn_tag tt
       JOIN tag tg ON tg.id = tt.tag_id AND tg.deleted_at IS NULL
      WHERE tt.txn_id = ?`,
    [cycleId]
  )
  return rows.map((r) => r.tag_id).filter(Boolean)
}

/** 一次取回多个周期的标签，避免列表页 N+1 查询 */
async function tagIdsByCycle(cycleIds) {
  const map = new Map()
  if (!Array.isArray(cycleIds) || cycleIds.length === 0) return map
  const marks = cycleIds.map(() => '?').join(',')
  const rows = await query(
    `SELECT tt.txn_id, tt.tag_id
       FROM txn_tag tt
       JOIN tag tg ON tg.id = tt.tag_id AND tg.deleted_at IS NULL
      WHERE tt.txn_id IN (${marks})`,
    cycleIds
  )
  for (const row of rows) {
    if (!map.has(row.txn_id)) map.set(row.txn_id, [])
    map.get(row.txn_id).push(row.tag_id)
  }
  return map
}

async function syncCycleTags(cycleId, tagIds) {
  await execute('DELETE FROM txn_tag WHERE txn_id = ?', [cycleId])
  const unique = [...new Set((Array.isArray(tagIds) ? tagIds : []).filter(Boolean))]
  for (const tagId of unique) {
    await execute('INSERT OR IGNORE INTO txn_tag (txn_id, tag_id) VALUES (?, ?)', [cycleId, tagId])
  }
}

export async function listCycles() {
  const rows = await query('SELECT * FROM cycle WHERE deleted_at IS NULL ORDER BY created_at ASC')
  const tagMap = await tagIdsByCycle(rows.map((r) => r.id))
  return rows.map((row) => normalizeCycle(row, tagMap.get(row.id) || []))
}

export async function getCycle(id) {
  const row = await queryOne('SELECT * FROM cycle WHERE id = ? AND deleted_at IS NULL', [id])
  if (!row) return null
  const tagIds = await listCycleTagIds(id)
  return normalizeCycle(row, tagIds)
}

function normalizeCycle(row, tagIds = []) {
  return {
    ...row,
    amount_cents: Number(row.amount_cents) || 0,
    weekday: row.weekday ? Number(row.weekday) : null,
    day_of_month: row.day_of_month ? Number(row.day_of_month) : null,
    // v25：每年用 month_of_year；每间隔天用 interval_days
    month_of_year: row.month_of_year ? Number(row.month_of_year) : null,
    interval_days: row.interval_days ? Number(row.interval_days) : null,
    // 周期标签（沿用 txn_tag；老仓库 / 老备份没有时按空数组）
    tag_ids: Array.isArray(tagIds) ? tagIds.filter(Boolean) : [],
    /*
     * 报销 / 预算标记（v22）
     * ★ 归一成布尔 + 数字 ★
     *   库里是 0/1，组件要布尔；报销状态本来就是三态数字。
     *   老周期没有这两列时按 0 处理，行为与升级前完全一致。
     */
    exclude_from_budget: Number(row.exclude_from_budget) === 1,
    reimburse_status: Number(row.reimburse_status) || 0,
    // v17：外币模板的两个字段。老库没有这两列时按 null（人民币）处理。
    original_currency: row.original_currency || null,
    original_amount_cents: row.original_amount_cents === null || row.original_amount_cents === undefined
      ? null
      : Number(row.original_amount_cents)
  }
}

/** 周期的触发描述，如「每天」「每周三」「每月15号」 */
export function recurrenceLabel(cycle) {
  if (!cycle) return ''
  if (cycle.recurrence === 'daily') return '每天'
  if (cycle.recurrence === 'weekly') {
    const w = Number(cycle.weekday) || 1
    // WEEKDAY_NAMES 是「周一…」；「每周」后面只留「三」，避免出现「每周周三」
    return `每周${(WEEKDAY_NAMES[w] || '周一').replace('周', '')}`
  }
  if (cycle.recurrence === 'biweekly') {
    const w = Number(cycle.weekday) || 1
    return `每两周${WEEKDAY_NAMES[w] || '一'}`
  }
  if (cycle.recurrence === 'yearly') {
    const mo = Number(cycle.month_of_year) || 1
    const d = Number(cycle.day_of_month) || 1
    return `每年${mo}月${d}日`
  }
  if (cycle.recurrence === 'interval') {
    const n = Math.max(1, Number(cycle.interval_days) || 1)
    return `每${n}天`
  }
  const d = Number(cycle.day_of_month) || 1
  return `每月${d}号`
}

/**
 * 校验周期输入
 */
function validateCycle(input) {
  if (!['expense', 'income', 'transfer'].includes(input.type)) throw new Error('周期类型不正确')
  if (!(Number(input.amount_cents) > 0)) throw new Error('周期金额必须大于 0')
  if (!input.account_id) throw new Error('周期必须指定账户')
  if (input.type === 'transfer') {
    if (!input.to_account_id) throw new Error('转账周期必须指定转入账户')
    if (input.to_account_id === input.account_id) throw new Error('转入账户不能与转出相同')
  } else if (!input.category_id) {
    throw new Error('周期必须指定分类')
  }
  const rec = input.recurrence
  if (!['daily', 'weekly', 'biweekly', 'monthly', 'yearly', 'interval'].includes(rec)) {
    throw new Error('周期规则不正确')
  }
  if ((rec === 'weekly' || rec === 'biweekly') && !(Number(input.weekday) >= 1 && Number(input.weekday) <= 7)) {
    throw new Error(rec === 'weekly' ? '每周周期必须指定周几' : '每两周周期必须指定周几')
  }
  if ((rec === 'monthly' || rec === 'yearly') && !(Number(input.day_of_month) >= 1 && Number(input.day_of_month) <= 31)) {
    throw new Error(rec === 'monthly' ? '每月周期必须指定几号' : '每年周期必须指定日期')
  }
  if (rec === 'yearly' && !(Number(input.month_of_year) >= 1 && Number(input.month_of_year) <= 12)) {
    throw new Error('每年周期必须指定月份')
  }
  if (rec === 'interval' && !(Number(input.interval_days) >= 1 && Number(input.interval_days) <= 365)) {
    throw new Error('间隔天数必须是 1~365')
  }
}

/**
 * 校验周期账户是否符合组合账户规则（与交易一致）：
 *   · 组合账户只用于支出 —— 收入、转账周期都不能用组合
 *
 * ★ 为什么周期这里也要拦 ★
 *   周期面板已经过滤了组合，但 API 层不能只依赖 UI ——
 *   万一有脏数据/别处调用，周期存进去了，到「记一笔」时
 *   createTransaction 才抛错，用户看到的是一笔「记不上的周期」，更迷惑。
 *   这里在创建/更新时就把不合法组合周期挡掉。
 *
 * @param {object} input 周期输入（含 type / account_id / to_account_id）
 */
async function assertCycleAccounts(input) {
  if (input.type === 'expense') return
  const src = await getAccount(input.account_id)
  if (src && src.isCombo) {
    throw new Error('组合账户只能用于支出周期，请选择真实账户')
  }
  if (input.type === 'transfer' && input.to_account_id) {
    const to = await getAccount(input.to_account_id)
    if (to && to.isCombo) {
      throw new Error('组合账户只能用于支出，不能用于转账周期')
    }
  }
}

/**
 * 新建周期。
 *
 * ★ 不立刻记第一笔 ★
 *   账户/用户可能只是先建好模板，当天（或这个月）并不想立刻落账。
 *   是否立刻记，由调用方（CyclePanel）按规则弹窗询问。
 *   游标初始化为今天 —— 创建当天按规则若「本就该发生」（如每天、或周/月恰好是当天），
 *   会在弹窗里询问用户；历史日期一概不回补。
 *
 * @returns {object} 新建的周期
 */
export async function createCycle(input) {
  validateCycle(input)
  await assertCycleAccounts(input)

  const now = Date.now()
  const id = input.id || prefixedId('cyc')

  await transaction(async () => {
    await execute(
      `INSERT INTO cycle (
        id, type, amount_cents, account_id, to_account_id, category_id, note,
        recurrence, weekday, day_of_month, month_of_year, interval_days,
        original_currency, original_amount_cents,
        created_at, updated_at, deleted_at,
        last_caught_up_day, exclude_from_budget, reimburse_status
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?,?,?)`,
      [
        id,
        input.type,
        /*
         * ★ 周期的 amount_cents 是「原币金额」★
         *   模板还没有发生日，不能提前折算；真正乘汇率在
         *   recordCycleForDay() 里按发生日汇率做。
         *   original_currency / original_amount_cents 必须一起落库，
         *   否则外币周期会被当成人民币模板补记（$20 → ¥20）。
         */
        Math.round(Number(input.amount_cents)),
        input.account_id,
        input.type === 'transfer' ? input.to_account_id : null,
        input.type === 'transfer' ? null : (input.category_id || null),
        input.note || '',
        input.recurrence,
        ['weekly', 'biweekly'].includes(input.recurrence) ? (Number(input.weekday) || 1) : null,
        ['monthly', 'yearly'].includes(input.recurrence) ? (Number(input.day_of_month) || 1) : null,
        input.recurrence === 'yearly' ? (Number(input.month_of_year) || 1) : null,
        input.recurrence === 'interval' ? (Number(input.interval_days) || 1) : null,
        input.original_currency || null,
        input.original_amount_cents === null || input.original_amount_cents === undefined
          ? null
          : Math.round(Number(input.original_amount_cents)),
        now,
        now,
        toDayKey(), // 游标初始化为今天：创建当天是否记，交给弹窗决定；历史不回补
        /*
         * 报销 / 预算标记（v22）
         * ★ 只有支出才存 ★
         *   收入/转账没有预算额度概念、也不可能报销；
         *   硬存上去会让补记出来的流水带着无意义的标记。
         */
        input.type === 'expense' && input.exclude_from_budget ? 1 : 0,
        input.type === 'expense' ? (Number(input.reimburse_status) || 0) : 0
      ]
    )
    // 周期模板标签：和周期行同一个事务，避免只存一半
    await syncCycleTags(id, input.tag_ids)
  })

  return getCycle(id)
}

/**
 * 更新周期（只改规则，不动已产生的流水）。
 */
export async function updateCycle(id, patch) {
  const existing = await getCycle(id)
  if (!existing) throw new Error('周期不存在')

  const merged = { ...existing, ...patch }
  validateCycle(merged)
  await assertCycleAccounts(merged)

  const fields = []
  const params = []
  const assign = (col, val) => { fields.push(`${col} = ?`); params.push(val) }

  if (patch.type !== undefined) assign('type', patch.type)
  if (patch.amount_cents !== undefined) assign('amount_cents', Math.round(Number(patch.amount_cents)))
  if (patch.account_id !== undefined) assign('account_id', patch.account_id)
  if (patch.to_account_id !== undefined) assign('to_account_id', patch.type === 'transfer' ? patch.to_account_id : null)
  if (patch.category_id !== undefined) assign('category_id', patch.type === 'transfer' ? null : patch.category_id)
  if (patch.note !== undefined) assign('note', patch.note || '')

  const mergedRec = patch.recurrence !== undefined ? patch.recurrence : existing.recurrence
  if (patch.recurrence !== undefined) assign('recurrence', patch.recurrence)
  if (patch.weekday !== undefined || patch.recurrence !== undefined) {
    const w = patch.weekday !== undefined ? patch.weekday : existing.weekday
    assign('weekday', ['weekly', 'biweekly'].includes(mergedRec) ? (Number(w) || 1) : null)
  }
  if (patch.day_of_month !== undefined || patch.recurrence !== undefined) {
    const d = patch.day_of_month !== undefined ? patch.day_of_month : existing.day_of_month
    assign('day_of_month', ['monthly', 'yearly'].includes(mergedRec) ? (Number(d) || 1) : null)
  }
  if (patch.month_of_year !== undefined || patch.recurrence !== undefined) {
    const mo = patch.month_of_year !== undefined ? patch.month_of_year : existing.month_of_year
    assign('month_of_year', mergedRec === 'yearly' ? (Number(mo) || 1) : null)
  }
  if (patch.interval_days !== undefined || patch.recurrence !== undefined) {
    const n = patch.interval_days !== undefined ? patch.interval_days : existing.interval_days
    assign('interval_days', mergedRec === 'interval' ? (Number(n) || 1) : null)
  }
  /*
   * ★ 外币模板字段（v17）★
   *   CyclePanel 保存时会把 original_currency / original_amount_cents 一起传上来；
   *   旧版这里漏了赋值，导致新建/编辑的外币周期在库里永远是 NULL，
   *   补记时按人民币处理（$20 记成 ¥20）。
   */
  if (patch.original_currency !== undefined) {
    assign('original_currency', patch.original_currency || null)
  }
  if (patch.original_amount_cents !== undefined) {
    assign(
      'original_amount_cents',
      patch.original_amount_cents === null ? null : Math.round(Number(patch.original_amount_cents))
    )
  }
  /*
   * 报销 / 预算标记（v22）
   * ★ 只认支出的值 ★
   *   切换成收入/转账时（patch.type 一起给的场景）要把它们清零，
   *   否则「先建成支出、勾了待报销，再改成收入」会留下脏标记。
   */
  const mergedType = patch.type !== undefined ? patch.type : merged.type
  if (patch.exclude_from_budget !== undefined) {
    assign('exclude_from_budget', mergedType === 'expense' && patch.exclude_from_budget ? 1 : 0)
  }
  if (patch.reimburse_status !== undefined) {
    assign('reimburse_status', mergedType === 'expense' ? (Number(patch.reimburse_status) || 0) : 0)
  }
  assign('updated_at', Date.now())
  params.push(id)

  await transaction(async () => {
    await execute(`UPDATE cycle SET ${fields.join(', ')} WHERE id = ?`, params)
    if (patch.tag_ids !== undefined) {
      await syncCycleTags(id, patch.tag_ids)
    }
  })
  return getCycle(id)
}

/**
 * 删除周期（软删除）。已产生的流水保留，只是不再关联新流水。
 */
export async function deleteCycle(id) {
  await transaction(async () => {
    await execute('UPDATE cycle SET deleted_at = ?, updated_at = ? WHERE id = ?', [Date.now(), Date.now(), id])
    // 周期模板删了，标签关联也一起清掉；已生成的流水标签不受影响
    await execute('DELETE FROM txn_tag WHERE txn_id = ?', [id])
  })
  return true
}

/**
 * 记一笔：按周期规则生成一笔流水，日期落在「下一次触发日」（今天算起）。
 *
 * ★ 日期只精确到「日」★
 *   周期是「每天 / 每周几 / 每月几号」这类规则，没有具体时刻，
 *   所以流水时刻用当天的中午 12:00（和「只传日期」的记账规则一致）。
 */
export async function recordCycle(id) {
  const c = await getCycle(id)
  if (!c) throw new Error('周期不存在')

  const day = nextOccurrence(c)
  /*
   * ★ 必须走 recordCycleForDay，不能直接 createTransaction ★
   *   外币周期模板的 amount_cents 是原币金额，只有 recordCycleForDay
   *   会按「发生日」汇率折算并写入原币快照。
   *   这里曾经直接拿 c.amount_cents 记成人民币，$20 会变成 ¥20。
   */
  return recordCycleForDay(id, day)
}

/** 两个本地日期相差多少天（用 UTC 归一，避开夏令时） */
function dayDiff(a, b) {
  const ua = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())
  const ub = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate())
  return Math.round((ub - ua) / 86400000)
}

/** 周期的锚点日（创建当天），每两周 / 每间隔天 / 每年都从这一天起算 */
function anchorDayOf(cycle) {
  const ms = Number(cycle && cycle.created_at)
  return ms ? parseDayKey(toDayKey(new Date(ms))) : parseDayKey(toDayKey())
}

/** 某个日期所在周的周一（weekday 1=周一 … 7=周日） */
function startOfWeek(date, weekday) {
  const target = (Number(weekday) || 1) % 7 // 7→0（周日）
  const diff = (date.getDay() - target + 7) % 7
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - diff)
}

/**
 * 「每两周」的起始周：创建日当天或之后第一个目标周几所在的那一周
 *
 * 例：周三创建、目标周一 → 起始周是下周一所在周，
 * 之后每隔一周的周一触发（而不是把创建那一周当成第 0 周）。
 */
function biweeklyAnchorWeek(cycle) {
  const anchor = anchorDayOf(cycle)
  const target = (Number(cycle.weekday) || 1) % 7
  const diff = (target - anchor.getDay() + 7) % 7
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() + diff)
  return startOfWeek(first, cycle.weekday)
}

/**
 * 下一次触发日（从今天起，含今天）。
 * 返回 YYYY-MM-DD。
 */
export function nextOccurrence(cycle) {
  const today = parseDayKey(toDayKey())
  const y = today.getFullYear()
  const m = today.getMonth()
  const d = today.getDate()
  const rec = cycle.recurrence

  if (rec === 'daily') return toDayKey(today)

  if (rec === 'weekly' || rec === 'biweekly') {
    const target = (Number(cycle.weekday) || 1) % 7 // 1=周一…7=周日 → JS getDay 0=周日
    let diff = (target - today.getDay() + 7) % 7
    if (rec === 'biweekly') {
      const anchor = anchorDayOf(cycle)
      const anchorWeek = biweeklyAnchorWeek(cycle)
      // 最多往后找 3 周：起始周 / 下一周 / 下下周 必有一周与起始周同奇偶
      for (let i = 0; i <= 20; i++) {
        const next = new Date(y, m, d + i)
        if (next.getDay() !== target || next < anchor) continue
        const weeks = Math.round((startOfWeek(next, cycle.weekday) - anchorWeek) / 604800000)
        if (weeks >= 0 && weeks % 2 === 0) return toDayKey(next)
      }
      // 理论上不会走到这里；兜底退回每周
      return toDayKey(new Date(y, m, d + diff))
    }
    return toDayKey(new Date(y, m, d + diff))
  }

  if (rec === 'yearly') {
    const mo = Math.max(1, Math.min(12, Number(cycle.month_of_year) || 1))
    const day = clampDayOfMonth(y, mo, Number(cycle.day_of_month) || 1)
    const thisYear = new Date(y, mo - 1, day)
    if (thisYear >= today) return toDayKey(thisYear)
    const ny = y + 1
    return toDayKey(new Date(ny, mo - 1, clampDayOfMonth(ny, mo, Number(cycle.day_of_month) || 1)))
  }

  if (rec === 'interval') {
    const n = Math.max(1, Number(cycle.interval_days) || 1)
    const anchor = anchorDayOf(cycle)
    if (today < anchor) return toDayKey(anchor)
    const diff = dayDiff(anchor, today)
    if (diff % n === 0) return toDayKey(today)
    return shiftDay(toDayKey(today), n - (diff % n))
  }

  // monthly
  const dayOfMonth = clampDayOfMonth(y, m + 1, Number(cycle.day_of_month) || 1)
  if (dayOfMonth >= d) return toDayKey(new Date(y, m, dayOfMonth))
  // 下个月
  const ny = m === 11 ? y + 1 : y
  const nm = m === 11 ? 0 : m + 1
  return toDayKey(new Date(ny, nm, clampDayOfMonth(ny, nm + 1, Number(cycle.day_of_month) || 1)))
}

/**
 * 每个周期的已记笔数（用于列表展示「N 笔」）。
 *
 * @returns {Promise<Record<string, number>>} cycleId -> 笔数
 */
export async function listCycleCounts() {
  const rows = await query(
    `SELECT cycle_id, COUNT(*) AS c FROM txn
     WHERE deleted_at IS NULL AND cycle_id IS NOT NULL
     GROUP BY cycle_id`
  )
  const map = {}
  rows.forEach((r) => { map[r.cycle_id] = Number(r.c) })
  return map
}

/**
 * 某周期的全部流水（按时间倒序）。
 */
export async function listCycleTxns(cycleId, opt = {}) {
  return listTransactions({ cycleId, ...opt })
}

/**
 * 某周期最近的流水（详情页用，默认 50 条）。
 */
export async function listRecentCycleTxns(cycleId, limit = 50) {
  return listTransactions({ cycleId, limit })
}

/**
 * 某周期已记流水的总笔数（详情页「已记 N 笔」用，避免拉全量）。
 */
export async function countCycleTxns(cycleId) {
  const row = await queryOne(
    'SELECT COUNT(*) AS c FROM txn WHERE deleted_at IS NULL AND cycle_id = ?',
    [cycleId]
  )
  return row ? Number(row.c) : 0
}

/**
 * 某个发生日是否落在该周期内（用于「新建/编辑时今天是否该记一笔」判断）。
 * @param {object} cycle 周期对象
 * @param {string} day YYYY-MM-DD
 * @returns {boolean}
 */
export function occursOnDay(cycle, day) {
  const days = occurrencesInRange(cycle, day, day)
  return days.length === 1 && days[0] === day
}

/**
 * 返回 YYYY-MM-DD 数组（升序）。
 *
 * ★ 纯本地日期运算，不碰数据库、不联网 ★
 *   daily   ：区间内每一天
 *   weekly  ：区间内所有 = 目标周几 的那天
 *   monthly ：区间内每个月的 day_of_month（用 clampDayOfMonth 兜 31 号）
 *
 * @param {object} cycle 周期对象（recurrence / weekday / day_of_month）
 * @param {string} startDay YYYY-MM-DD 含
 * @param {string} endDay   YYYY-MM-DD 含
 */
export function occurrencesInRange(cycle, startDay, endDay) {
  const out = []
  const start = parseDayKey(startDay)
  const end = parseDayKey(endDay)
  if (!start || !end || end < start) return out

  const rec = cycle.recurrence
  const weekday = (Number(cycle.weekday) || 1) % 7 // 1=周一…7=周日 → JS getDay 0=周日
  const dom = Number(cycle.day_of_month) || 1
  const monthOfYear = Math.max(1, Math.min(12, Number(cycle.month_of_year) || 1))
  const intervalDays = Math.max(1, Number(cycle.interval_days) || 1)
  const anchor = anchorDayOf(cycle)
  const anchorWeek = rec === 'biweekly' ? biweeklyAnchorWeek(cycle) : null

  // 逐日扫描区间（区间最多几十/几百天，JS 循环成本可忽略）
  const cur = new Date(start.getFullYear(), start.getMonth(), start.getDate())
  while (cur <= end) {
    const y = cur.getFullYear()
    const m = cur.getMonth()
    const d = cur.getDate()
    let hit = false
    if (rec === 'daily') {
      hit = true
    } else if (rec === 'weekly') {
      hit = cur.getDay() === weekday
    } else if (rec === 'biweekly') {
      if (cur.getDay() === weekday && cur >= anchor) {
        const weeks = Math.round((startOfWeek(cur, cycle.weekday) - anchorWeek) / 604800000)
        hit = weeks % 2 === 0
      }
    } else if (rec === 'monthly') {
      hit = d === clampDayOfMonth(y, m + 1, dom)
    } else if (rec === 'yearly') {
      hit = cur >= anchor &&
        (m + 1) === monthOfYear &&
        d === clampDayOfMonth(y, m + 1, dom)
    } else if (rec === 'interval') {
      if (cur >= anchor) {
        const diff = dayDiff(anchor, cur)
        hit = diff >= 0 && diff % intervalDays === 0
      }
    }
    if (hit) out.push(toDayKey(cur))
    cur.setDate(cur.getDate() + 1)
  }
  return out
}

/**
 * 按指定发生日给周期记一笔（日期精确落到 day，而不是「今天」）。
 *
 * ★ 与 recordCycle 的区别 ★
 *   自动补记要把 occurred_day 设成「应该发生的那天」（比如 10-15 的房租，
 *   用户在 10-20 打开才补记，occurred_day 仍应是 2026-10-15，而非今天）。
 *
 * ★ 外币周期按「当单所在日」的汇率折算（用户拍板口径）★
 *   一个「每月 15 号扣 20 美元」的订阅，10 月那次要用 10-15 的汇率，
 *   9 月那次用 9-15 的 —— 而不是创建周期时的汇率。
 *   汇率查不到时退回原始 CNY 金额（宁可按 CNY 记，也不丢这笔账），
 *   并把情况打在日志里。
 */
export async function recordCycleForDay(id, day) {
  const c = await getCycle(id)
  if (!c) throw new Error('周期不存在')

  /*
   * ★ 外币折算：先取「发生日当天」的汇率 ★
   *   周期表里 original_currency 非空才算外币周期；
   *   amount_cents 对周期而言是**原币金额**（与 txn 的语义不同，
   *   因为周期是模板，还没有折算这一步）。
   */
  let amountCents = c.amount_cents
  let rate = null
  if (c.original_currency && c.original_currency !== 'CNY') {
    const got = await getRateForDay(day, c.original_currency)
    if (got && got.rate > 0) {
      rate = got.rate
      amountCents = Math.round(c.amount_cents * got.rate)
    } else {
      // 拿不到历史汇率：保持原样记成 CNY，并留痕
      console.warn(
        `[cycle] ${day} ${c.original_currency} 汇率不可用，` +
        `本笔按人民币 ${(c.amount_cents / 100).toFixed(2)} 记录`
      )
    }
  }

  return createTransaction({
    type: c.type,
    amount_cents: amountCents,
    account_id: c.account_id,
    to_account_id: c.type === 'transfer' ? c.to_account_id : null,
    category_id: c.type === 'transfer' ? null : c.category_id,
    note: c.note || '',
    // 周期模板标签跟着每一次补记一起落到流水
    tag_ids: Array.isArray(c.tag_ids) ? c.tag_ids : [],
    occurred_day: day,
    cycle_id: id,
    // 外币快照（拿到汇率才写，否则保持 NULL = 人民币）
    original_currency: rate ? c.original_currency : null,
    original_amount_cents: rate ? c.amount_cents : null,
    exchange_rate: rate,
    /*
     * ★ 报销 / 预算标记随周期一起记账（v22）★
     *   周期模板上勾了「待报销」或「不计入预算」，
     *   以后每次自动补记都应该带着这两个标记 ——
     *   否则用户每补记一笔就得回去重新勾一次。
     */
    exclude_from_budget: c.exclude_from_budget === true,
    /*
     * ★ 只允许「待报销」，不允许「已报销」★
     *   已报销要确认实报金额与到账账户，只能走报销管理页。
     *   老数据里万一是 2（不该出现），这里降级成待报销，
     *   而不是让补记直接失败。
     */
    reimburse_status: Number(c.reimburse_status) === 1 ? 1 : 0
  })
}

/** 查询某周期在某天是否已记过（按 occurred_day 存在性，天然幂等） */
async function cycleHasTxnOn(cycleId, day) {
  const row = await queryOne(
    `SELECT 1 AS hit FROM txn
     WHERE deleted_at IS NULL AND cycle_id = ? AND occurred_day = ? LIMIT 1`,
    [cycleId, day]
  )
  return Boolean(row)
}

/**
 * 把某一天标记为「用户不要」。
 *
 * ★ 什么时候调用 ★
 *   1. 建周期时用户选「本天先不记一笔」
 *   2. 用户主动删掉某笔由周期产生的流水
 *   这两次都是明确表达「这一天不要再补」，记下来以后就永久跳过。
 *
 * ★ 为什么不用「查软删的 txn」代替 ★
 *   软删的 txn 在用户新建周期/改周期后可能被清理，
 *   而且「本天先不记」根本没有产生 txn 可以删。
 *   单独一张 cycle_skip 表语义更明确，也不会被别的清理逻辑误伤。
 *
 * @param {string} cycleId
 * @param {string} day YYYY-MM-DD
 */
export async function skipCycleDay(cycleId, day) {
  if (!cycleId || !day) return
  try {
    await execute(
      'INSERT OR IGNORE INTO cycle_skip (cycle_id, day, created_at) VALUES (?,?,?)',
      [cycleId, day, Date.now()]
    )
  } catch (e) {
    console.warn('[cycle] 记录跳过日失败:', cycleId, day, e && e.message)
  }
}

/** 某周期在某天是否被用户标记为「不要」 */
async function cycleSkippedOn(cycleId, day) {
  try {
    const row = await queryOne(
      'SELECT 1 AS hit FROM cycle_skip WHERE cycle_id = ? AND day = ? LIMIT 1',
      [cycleId, day]
    )
    return Boolean(row)
  } catch (e) {
    // 表还没建（老版本库）时按「没跳过」处理，不影响补记主流程
    return false
  }
}

/** 读取某周期的全部跳过日（补记时一次性取出来，避免逐日查库） */
async function listCycleSkips(cycleId) {
  try {
    const rows = await query(
      'SELECT day FROM cycle_skip WHERE cycle_id = ?',
      [cycleId]
    )
    return new Set(rows.map((r) => r.day))
  } catch (e) {
    return new Set()
  }
}

/**
 * 打开 App 时跑：把所有周期「漏掉的发生日」补齐。
 *
 * ★ 游标做法（幂等 + 不重建已删的账）★
 *   每个周期有 last_caught_up_day（游标），创建时初始化为今天、
 *   每次 catchUp 结束推到今天。
 *   本次处理区间 = (游标, 今天]，即「晚于游标、且含今天」的部分。
 *   这样：
 *     - 同一天多次进 app：第二次游标已是今天，区间为空，不重复记；
 *     - 用户手动删掉某条自动补的账：那天已 <= 游标，不会重建。
 *
 * ★ 补全部漏掉的（不是只补当前这次）★
 *   若 app 两个月没打开，每月周期会一次性补记那两个月里所有发生日；
 *   每天周期一周没打开，会补记 7 条。
 *
 * ★ 防重复的第二道保险 ★
 *   即便游标异常，写入前仍按 occurred_day 查重（cycleHasTxnOn），绝不产生重复账。
 *
 * ★ 安全上限 ★
 *   单个周期单次最多补 MAX_CATCHUP_PER_CYCLE 条，防止极端断更
 *   （如一年没开 + 每天周期）一次刷出几百条。
 *   ★ 达到上限时游标停在最后一条已处理的日期 ★
 *     下次打开 App 会从下一天继续补，不再把剩余历史空缺永久丢掉。
 *
 * ★ 单日失败不推进游标 ★
 *   某一天写库失败（磁盘/约束/临时错误）时，游标停在它的前一天，
 *   下次启动会重试这一天。旧实现无论成败都把游标推到今天，
 *   失败的账永远不会再补。
 *
 * @returns {{ cycleId: string, added: number }[]} 每个周期补记了几条
 */
export const MAX_CATCHUP_PER_CYCLE = 90

export async function catchUpCycles(today = toDayKey()) {
  const cycles = await listCycles()
  const result = []

  for (const c of cycles) {
    // 处理起点：游标次日（严格晚于游标），游标为空兜底为今天
    const start = c.last_caught_up_day && c.last_caught_up_day < today
      ? shiftDay(c.last_caught_up_day, 1)
      : today
    const days = occurrencesInRange(c, start, today)
    if (days.length === 0) {
      // 没有待处理的发生日，也要推进游标（避免空区间后游标永远滞后）
      await execute('UPDATE cycle SET last_caught_up_day = ? WHERE id = ?', [today, c.id])
      continue
    }

    let added = 0
    /*
     * 游标只推进到「真正处理完」的那一天：
     *   · 正常补记 / 已存在 / 用户跳过 → cursor = d
     *   · 写库失败 → cursor 停在前一天，下次重试 d
     *   · 达到 90 条上限 → cursor 停在最后处理日，下次继续
     *   · 全部处理完 → cursor = today
     */
    let cursor = c.last_caught_up_day || ''
    let failed = false
    let capped = false
    // 一次性取出该周期的跳过日，避免逐日查库
    const skipped = await listCycleSkips(c.id)
    for (const d of days) {
      if (added >= MAX_CATCHUP_PER_CYCLE) {
        capped = true
        break
      }
      try {
        /*
         * ★ 用户明确说过「这天不要」，就永远不补 ★
         *   两种情况会写进 cycle_skip：
         *     · 建周期时选「本天先不记」
         *     · 用户主动删掉了这天由周期产生的流水
         *   不加这个判断的话，用户删一次、下次进 App 又补回来，
         *   删多少次都没用 —— 这正是反馈里的 bug。
         */
        if (skipped.has(d)) {
          cursor = d
          continue
        }
        // 第二道防重：游标异常时也不产生重复账
        if (await cycleHasTxnOn(c.id, d)) {
          cursor = d
          continue
        }
        await recordCycleForDay(c.id, d)
        added++
        cursor = d
      } catch (e) {
        failed = true
        /*
         * 失败日要重试：游标停在它的前一天。
         * 如果之前没有游标（极老数据），也补一个「前一天」，
         * 否则下次 start=今天 会直接跳过这一天。
         */
        if (!cursor) cursor = shiftDay(d, -1)
        console.warn('[cycle] catchUp 记一笔失败，游标停在失败日前一天:', c.id, d, e && e.message)
        break
      }
    }

    if (!failed && !capped) cursor = today
    // 首次失败且没有旧游标时，cursor 可能仍是空串；此时不写，交给下次
    if (cursor && cursor !== c.last_caught_up_day) {
      await execute('UPDATE cycle SET last_caught_up_day = ? WHERE id = ?', [cursor, c.id])
    }
    if (added > 0) result.push({ cycleId: c.id, added })
  }

  return result
}

export { toMonthKey }
