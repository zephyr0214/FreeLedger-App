/**
 * 年度热力图的纯计算工具（个人信息页 / 统计页热力图）
 *
 * ★ 为什么放在 utils ★
 *   格子怎么排、颜色分几档全是纯函数逻辑，可以脱离页面用 Node 测试；
 *   组件只负责画。项目里月历/图表的等级计算也都在 utils 层。
 */

import { parseDayKey, dayCountInclusive } from './date.js'

/** 两位补零 */
function pad2(n) {
  return String(n).padStart(2, '0')
}

/**
 * 一组金额的四分位阈值（动态范围）
 *
 * ★ 为什么每年重新算，而不是固定金额档位 ★
 *   用户有的年份天天几百、有的年份只有零星几笔几十块；
 *   固定档位（如 100/500/1000）会让某些年份整片同色，热力图失去意义。
 *   按当年实际有值的月份取 25/50/75/95 分位，颜色深浅始终能分出层次。
 *
 * @param {number[]} values 已去零（可选）的金额数组
 * @returns {number[]} [t1,t2,t3,t4]，没有数据时全是 0
 */
function quantileThresholds(values) {
  const list = (values || [])
    .map((v) => Number(v) || 0)
    .filter((v) => v > 0)
    .sort((a, b) => a - b)

  if (list.length === 0) return [0, 0, 0, 0]

  /*
   * 最近秩法取分位：ceil(N*p)-1
   *   4 个值 [100,200,300,400] → [100,200,300,400]，
   *   每个有支出的月份都能落在 1~4 档里；
   *   写成 floor(N*p) 会在 N=4 时取到第二个值，首尾两档永远用不上。
   */
  const pick = (p) => list[Math.max(0, Math.ceil(list.length * p) - 1)]
  return [pick(0.25), pick(0.5), pick(0.75), pick(0.95)]
}

/**
 * 一年的每日支出分位数阈值（月历等按天着色用）
 *
 * @param {Object<string,{expense:number}>} dayData 按日汇总
 * @returns {number[]} [t1,t2,t3,t4]，没有支出时全是 0
 */
export function heatThresholds(dayData) {
  return quantileThresholds(
    Object.values(dayData || {}).map((d) => Number(d && d.expense) || 0)
  )
}

/**
 * 某天支出落在 0~4 哪一档
 *
 * 口径与首页月历（CalendarGrid）一致：
 * 0 = 没支出（底色留白），1~4 逐级加深。
 *
 * @param {number} amount 分
 * @param {number[]} thresholds heatThresholds 的结果
 */
export function heatLevelOf(amount, thresholds) {
  const n = Number(amount) || 0
  if (n <= 0) return 0
  const [t1, t2, t3, t4] = thresholds || [0, 0, 0, 0]
  if (n <= t1) return 1
  if (n <= t2) return 2
  if (n <= t3) return 3
  if (n <= t4) return 4
  return 4
}

/**
 * 生成某一年热力图的「半年块」数据
 *
 * ★ 布局（用户要求）★
 *   仍然是 GitHub 样式：一列 = 一周（周一~周日），每格 = 一天，格子是正方形；
 *   但整年拆成两块，各自单独成行：
 *     1~6 月一块、7~12 月一块。
 *   半年只有 26 周左右，格子能做得比 53 周挤在一行时大很多。
 *
 * ★ 动态范围 ★
 *   · 今年 1~6 月：只显示 1~6 这块（7~12 还没发生）；
 *   · 今年 7~12 月：当前半年放上面（7~12 在上、1~6 在下，用户要求）；
 *   · 往年：完整两块，按 1~6 / 7~12 顺序；
 *   · 未来年份：返回空数组。
 *
 * ★ 每块内部的边界 ★
 *   1 月 1 日 / 7 月 1 日不是周一时，网格从所在周的周一补起，
 *   补位格（上一年的 12 月底、下一年的 1 月初）inBlock = false，画成透明，
 *   保证每块都是整齐的 7 行。
 *
 * @param {number} year
 * @param {Object<string,{expense:number,count?:number}>} dayData 该年的按日汇总
 * @param {Date} today 可注入，便于测试
 * @returns {Array<{key:string,label:string,weeks:Array<{label:string,cells:Array}>}>}
 */
export function buildYearHeatBlocks(year, dayData, today = new Date()) {
  const y = Number(year)
  if (!Number.isFinite(y) || y <= 0) return []

  const nowY = today.getFullYear()
  if (y > nowY) return []

  const thresholds = heatThresholds(dayData)

  /**
   * 生成半年块（startMonth: 0 = 1~6 月，6 = 7~12 月）
   *
   * ★ 半年内一律画满 ★
   *   用户要求「还没到的日期也显示出来」：
   *   今年下半年的 11 月、12 月虽然还没到，也照常画成空白格，
   *   不把网格截断在今天 —— 和 GitHub 的全年贡献图一致。
   */
  const buildHalf = (startMonth) => {
    const start = new Date(y, startMonth, 1)
    const end = new Date(y, startMonth + 6, 0) // 这半年的最后一天

    /* 网格从包含 1 号的周的周一开始 */
    const offset = (start.getDay() + 6) % 7
    const gridStart = new Date(y, startMonth, 1 - offset)

    /* 网格到包含结束日的周的周日结束 */
    const endOffset = (end.getDay() + 6) % 7
    const gridEnd = new Date(end.getFullYear(), end.getMonth(), end.getDate() + (6 - endOffset))

    const weekCount = Math.floor((gridEnd - gridStart) / 86400000 / 7) + 1
    const weeks = []
    let lastMonth = -1

    for (let w = 0; w < weekCount; w++) {
      const cells = []
      let label = ''

      for (let d = 0; d < 7; d++) {
        const date = new Date(
          gridStart.getFullYear(),
          gridStart.getMonth(),
          gridStart.getDate() + w * 7 + d
        )
        const inBlock = date.getFullYear() === y &&
          date.getTime() >= start.getTime() &&
          date.getTime() <= end.getTime()

        if (inBlock && date.getMonth() !== lastMonth) {
          lastMonth = date.getMonth()
          if (!label) label = `${lastMonth + 1}月`
        }

        const key = inBlock
          ? `${y}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
          : `pad-${startMonth}-${w}-${d}`
        const v = inBlock ? (dayData && dayData[key]) || null : null
        const expense = Number(v && v.expense) || 0

        cells.push({
          key,
          expense,
          count: Number(v && v.count) || 0,
          level: inBlock ? heatLevelOf(expense, thresholds) : 0,
          inBlock
        })
      }

      weeks.push({ label, cells })
    }

    return { weeks }
  }

  const makeBlock = (key, half) => ({ key, weeks: half.weeks })

  if (y === nowY) {
    const currentMonth = today.getMonth() + 1
    if (currentMonth <= 6) {
      // 上半年还没过完 → 下半年那块根本不显示
      return [makeBlock('h1', buildHalf(0))]
    }
    // 当前在下半年 → 7~12 在上、1~6 在下
    return [
      makeBlock('h2', buildHalf(6)),
      makeBlock('h1', buildHalf(0))
    ]
  }

  return [
    makeBlock('h1', buildHalf(0)),
    makeBlock('h2', buildHalf(6))
  ]
}

/** 某一年按日汇总里的支出总额（分） */
export function yearHeatTotal(dayData) {
  let sum = 0
  for (const d of Object.values(dayData || {})) {
    sum += Number(d && d.expense) || 0
  }
  return sum
}

/**
 * 生成「任意区间」的热力图周列（统计页热力图面板用）
 *
 * ★ 只画所选区间 ★
 *   从 startDay 所在周的周一开始、endDay 所在周的周日结束；
 *   区间外的补位格 inRange=false（组件画透明），不会混进别的日期。
 *
 * ★ 少于 minDays 不画 ★
 *   用户要求：天数小于 30 不予绘制。返回 { days, weeks: [] }，
 *   调用方据此整块隐藏（不是画一张空白图）。
 *
 * @param {string} startDay YYYY-MM-DD
 * @param {string} endDay   YYYY-MM-DD
 * @param {Object<string,{expense:number,count?:number}>} dayData
 * @param {number} minDays 最少天数（默认 30）
 * @returns {{days:number, weeks:Array<{label:string, cells:Array}>}}
 */
export function buildRangeHeatWeeks(startDay, endDay, dayData, minDays = 30) {
  const days = dayCountInclusive(startDay, endDay)
  if (!days || days < minDays) return { days: days || 0, weeks: [] }

  const start = parseDayKey(startDay)
  const end = parseDayKey(endDay)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return { days: 0, weeks: [] }
  }

  const thresholds = heatThresholds(dayData)

  /* 网格从包含开始日的那一周的周一开始，到结束日那一周的周日结束 */
  const startOffset = (start.getDay() + 6) % 7 // 周一 = 0
  const gridStart = new Date(start.getFullYear(), start.getMonth(), start.getDate() - startOffset)
  const endOffset = (end.getDay() + 6) % 7
  const gridEnd = new Date(end.getFullYear(), end.getMonth(), end.getDate() + (6 - endOffset))

  const weekCount = Math.floor((gridEnd - gridStart) / 86400000 / 7) + 1
  const weeks = []

  for (let w = 0; w < weekCount; w++) {
    const cells = []
    // 区间第一天那一周先标起始月份；之后哪周出现「1 号」就标那个月
    let label = w === 0 ? `${start.getMonth() + 1}月` : ''

    for (let d = 0; d < 7; d++) {
      const date = new Date(
        gridStart.getFullYear(),
        gridStart.getMonth(),
        gridStart.getDate() + w * 7 + d
      )
      const inRange = date.getTime() >= start.getTime() && date.getTime() <= end.getTime()
      const key = inRange
        ? `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
        : `pad-${w}-${d}`

      if (!label && inRange && date.getDate() === 1) {
        label = `${date.getMonth() + 1}月`
      }

      const v = inRange ? (dayData && dayData[key]) || null : null
      const expense = Number(v && v.expense) || 0
      cells.push({
        key,
        inRange,
        expense,
        count: Number(v && v.count) || 0,
        level: inRange ? heatLevelOf(expense, thresholds) : 0
      })
    }

    weeks.push({ label, cells })
  }

  return { days, weeks }
}
