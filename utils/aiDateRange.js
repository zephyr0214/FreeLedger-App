/**
 * AI 对话：从自然语言问题里解析出「要查哪段时间」
 *
 * ★ 为什么需要它 ★
 *   以前对话页只有两条分支：问题里带「周」→ 近 7 天，其余一律本月。
 *   用户问「去年双十一」「最近三个月」「2024 年 3 到 5 月」时，
 *   模型拿到的仍然是本月数据，只能硬答或说没有。
 *
 * ★ 为什么是纯函数 ★
 *   日期推断错一天，整个回答都是错的；把它放到 utils 层，
 *   可以用 Node 把各种说法逐条钉住，不用起 App 手动试。
 *
 * ★ 返回值统一为「起止日」★
 *   下游 stats.js 只认 startDay / endDay / monthKey：
 *     整月 → 同时给 monthKey（走索引、口径与统计页一致）
 *     其它 → 给 startDay / endDay
 */

/** 两位补零 */
function pad2(n) {
  return String(n).padStart(2, '0')
}

/** Date -> YYYY-MM-DD（本地时区，不能用 toISOString） */
function dayKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

/** 构造本地零点 Date；非法日期返回 null */
function makeDate(y, m, d) {
  const dt = new Date(y, m - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null
  return dt
}

function startOfMonth(y, m) {
  return dayKey(new Date(y, m - 1, 1))
}

function endOfMonth(y, m) {
  return dayKey(new Date(y, m, 0))
}

function addDays(date, delta) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + delta)
}

/** 中文数字（一~九十九）转阿拉伯数字 */
function cnToNumber(raw) {
  const s = String(raw || '').trim()
  if (/^\d+$/.test(s)) return Number(s)
  const map = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  if (s === '十') return 10
  if (s.includes('十')) {
    const [a, b] = s.split('十')
    return (a ? map[a] || 0 : 1) * 10 + (b ? map[b] || 0 : 0)
  }
  return map[s] || NaN
}

/** 今年 / 去年 / 前年 -> 年份 */
function yearFromWord(word, today) {
  const y = today.getFullYear()
  if (word === '今年' || word === '本年') return y
  if (word === '去年' || word === '上年' || word === '上一年') return y - 1
  if (word === '前年') return y - 2
  return null
}

/** 多个关键词里最早出现的位置（没有返回 Infinity） */
function firstIndex(text, words) {
  let best = Infinity
  for (const w of words) {
    const i = text.indexOf(w)
    if (i >= 0 && i < best) best = i
  }
  return best
}

function monthResult(y, m) {
  if (m < 1 || m > 12) return null
  const mk = `${y}-${pad2(m)}`
  return {
    type: 'month',
    startDay: startOfMonth(y, m),
    endDay: endOfMonth(y, m),
    monthKey: mk,
    label: `${y}年${m}月`,
    explicit: true
  }
}

function yearResult(y) {
  return {
    type: 'year',
    startDay: `${y}-01-01`,
    endDay: `${y}-12-31`,
    monthKey: '',
    label: `${y}年`,
    explicit: true
  }
}

function dayResult(date) {
  const key = dayKey(date)
  return {
    type: 'day',
    startDay: key,
    endDay: key,
    monthKey: '',
    label: key,
    explicit: true
  }
}

function spanResult(startDate, endDate, type, monthKey = '') {
  if (!startDate || !endDate) return null
  let a = startDate
  let b = endDate
  if (a.getTime() > b.getTime()) {
    const t = a
    a = b
    b = t
  }
  const startDay = dayKey(a)
  const endDay = dayKey(b)
  return {
    type,
    startDay,
    endDay,
    monthKey,
    label: startDay === endDay ? startDay : `${startDay} 至 ${endDay}`,
    explicit: true
  }
}

/** 默认区间：当前自然月（保持旧行为） */
function currentMonthResult(today) {
  const r = monthResult(today.getFullYear(), today.getMonth() + 1)
  r.explicit = false
  return r
}

/**
 * 从问题里解析要查询的日期区间。
 *
 * 支持的常见说法：
 *   · 今天 / 昨天 / 前天
 *   · 本周 / 上周；本月 / 上个月；今年 / 去年 / 前年
 *   · 最近 7 天 / 近两周 / 最近三个月 / 近半年 / 近五年
 *   · 2025年11月 / 2025-11 / 2025年 / 2025年11月11日
 *   · 2025年3月到5月 / 2024年11月到2025年2月
 *   · 2025年11月11日 至 2025年12月31日
 *   · 今年一季度 / 去年下半年 / 2025年Q1
 *   · 双十一 / 去年双十二 / 618
 *
 * 多个区间同时出现时（「本月比上月」），选「当前区间」：
 *   绝对日期 > 本月/本周/今年 > 最近 N 天 > 上月/去年 > 单个日期/月。
 *
 * @param {string} question 用户问题
 * @param {{today?: Date}} [options] 可注入今天，便于测试
 * @returns {{type:string,startDay:string,endDay:string,monthKey:string,label:string,explicit:boolean}}
 */
export function resolveAiDateRange(question, options = {}) {
  const today = options.today instanceof Date ? options.today : new Date()
  const text = String(question || '')
    .replace(/[０-９]/g, (c) => String(c.charCodeAt(0) - 0xff10))
    .replace(/[Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))

  const candidates = []
  const add = (priority, index, result) => {
    if (result && result.startDay && result.endDay) {
      candidates.push({ priority, index, result })
    }
  }

  /* ------------------------------------------------ 绝对日期 / 区间 */

  const dateRe = /(\d{4})\s*(?:年|[-/.])\s*(\d{1,2})\s*(?:月|[-/.])\s*(\d{1,2})\s*[日号]?/g
  const dates = []
  let dm
  while ((dm = dateRe.exec(text)) !== null) {
    const d = makeDate(Number(dm[1]), Number(dm[2]), Number(dm[3]))
    if (d) dates.push({ date: d, index: dm.index, end: dm.index + dm[0].length })
  }

  for (let i = 0; i + 1 < dates.length; i++) {
    const a = dates[i]
    const b = dates[i + 1]
    const between = text.slice(a.end, b.index)
    if (/^\s*(?:到|至|~|～|—|－|-)\s*$/.test(between)) {
      add(100, a.index, spanResult(a.date, b.date, 'custom'))
    }
  }

  for (const item of dates) {
    add(90, item.index, dayResult(item.date))
  }

  /* ------------------------------------------------ 绝对月份 / 区间 */

  const monthBetween = [
    /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(?:到|至|~|～|—|－|-)\s*(\d{4})\s*年\s*(\d{1,2})\s*月/g,
    /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(?:到|至|~|～|—|－|-)\s*(\d{1,2})\s*月/g,
    /(\d{4})\s*年\s*(\d{1,2})\s*[-~～—－至到]\s*(\d{1,2})\s*月/g
  ]

  for (const re of monthBetween) {
    let mm
    while ((mm = re.exec(text)) !== null) {
      const y1 = Number(mm[1])
      const m1 = Number(mm[2])
      const hasYear2 = mm.length === 5
      const y2 = hasYear2 ? Number(mm[3]) : y1
      const m2 = Number(hasYear2 ? mm[4] : mm[3])
      const a = makeDate(y1, m1, 1)
      const b = makeDate(y2, m2, 1)
      if (!a || !b) continue
      const start = a.getTime() <= b.getTime() ? startOfMonth(y1, m1) : startOfMonth(y2, m2)
      const end = a.getTime() <= b.getTime() ? endOfMonth(y2, m2) : endOfMonth(y1, m1)
      add(96, mm.index, {
        type: 'custom',
        startDay: start,
        endDay: end,
        monthKey: '',
        label: `${start.replace(/-/g, '/')} 至 ${end.replace(/-/g, '/')}`,
        explicit: true
      })
    }
  }

  const monthSingleRe = /(\d{4})\s*年\s*(\d{1,2})\s*月/g
  let ms
  while ((ms = monthSingleRe.exec(text)) !== null) {
    add(82, ms.index, monthResult(Number(ms[1]), Number(ms[2])))
  }
  const isoMonthRe = /(\d{4})[-/.](\d{1,2})(?![-/.\d])/g
  let im
  while ((im = isoMonthRe.exec(text)) !== null) {
    add(80, im.index, monthResult(Number(im[1]), Number(im[2])))
  }

  /* ------------------------------------------------ 季度 / 半年 */

  const quarterRe = /(今年|去年|前年)?\s*(?:(\d{4})\s*年)?\s*(?:第)?\s*([1-4一二三四])\s*季度/g
  let qm
  while ((qm = quarterRe.exec(text)) !== null) {
    const y = Number(qm[2]) || yearFromWord(qm[1], today) || today.getFullYear()
    const q = cmDigit(qm[3])
    if (!q) continue
    const startMonth = (q - 1) * 3 + 1
    const start = makeDate(y, startMonth, 1)
    const end = makeDate(y, startMonth + 2, new Date(y, startMonth + 2, 0).getDate())
    add(94, qm.index, spanResult(start, end, 'custom'))
  }

  const quarterQRe = /(?:(\d{4})\s*年?\s*)?[Qq]\s*([1-4])/g
  let qq
  while ((qq = quarterQRe.exec(text)) !== null) {
    const y = Number(qq[1]) || today.getFullYear()
    const q = Number(qq[2])
    const startMonth = (q - 1) * 3 + 1
    const start = makeDate(y, startMonth, 1)
    const end = makeDate(y, startMonth + 2, new Date(y, startMonth + 2, 0).getDate())
    add(94, qq.index, spanResult(start, end, 'custom'))
  }

  const halfRe = /(今年|去年|前年)?\s*(?:(\d{4})\s*年)?\s*(上|下)半年/g
  let hm
  while ((hm = halfRe.exec(text)) !== null) {
    const y = Number(hm[2]) || yearFromWord(hm[1], today) || today.getFullYear()
    const startMonth = hm[3] === '上' ? 1 : 7
    const start = makeDate(y, startMonth, 1)
    // 半年结束日：最后一个月（6 月 / 12 月）的最后一天
    const end = new Date(y, startMonth + 5, 0)
    add(94, hm.index, spanResult(start, end, 'custom'))
  }

  /* ------------------------------------------------ 节日 / 无年份日期 */

  const festivalToYearEndRe = /(去年|今年|前年)?\s*(双十一|双十二|618)\s*(?:到|至|~|～|—|－|-)\s*(?:年底|年末|年底前|12\s*月底|12\s*月\s*31\s*[日号]?)/g
  let fte
  while ((fte = festivalToYearEndRe.exec(text)) !== null) {
    const month = fte[2] === '双十一' ? 11 : fte[2] === '双十二' ? 12 : 6
    const day = fte[2] === '618' ? 18 : month === 11 ? 11 : 12
    let y = yearFromWord(fte[1], today)
    if (!y) {
      const thisYear = makeDate(today.getFullYear(), month, day)
      y = thisYear && thisYear.getTime() <= today.getTime()
        ? today.getFullYear()
        : today.getFullYear() - 1
    }
    add(98, fte.index, spanResult(makeDate(y, month, day), makeDate(y, 12, 31), 'custom'))
  }

  const festivalRe = /(去年|今年|前年)?\s*(双十一|双十二|618)/g
  let fm
  while ((fm = festivalRe.exec(text)) !== null) {
    const month = fm[2] === '双十一' ? 11 : fm[2] === '双十二' ? 12 : 6
    const day = fm[2] === '618' ? 18 : month === 11 ? 11 : 12
    let y = yearFromWord(fm[1], today)
    if (!y) {
      const thisYear = makeDate(today.getFullYear(), month, day)
      y = thisYear && thisYear.getTime() <= today.getTime()
        ? today.getFullYear()
        : today.getFullYear() - 1
    }
    add(88, fm.index, dayResult(makeDate(y, month, day)))
  }

  const noYearDateRe = /(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g
  let nm
  while ((nm = noYearDateRe.exec(text)) !== null) {
    const m = Number(nm[1])
    const d = Number(nm[2])
    let y = today.getFullYear()
    let date = makeDate(y, m, d)
    if (date && date.getTime() > today.getTime()) {
      y -= 1
      date = makeDate(y, m, d)
    }
    add(78, nm.index, date ? dayResult(date) : null)
  }

  /* ------------------------------------------------ 相对月份（去年11月等） */

  const relMonthRe = /(今年|去年|前年)\s*(\d{1,2})\s*月/g
  let rmm
  while ((rmm = relMonthRe.exec(text)) !== null) {
    const y = yearFromWord(rmm[1], today)
    add(91, rmm.index, monthResult(y, Number(rmm[2])))
  }

  const relMonthSpanRe = /(今年|去年|前年)\s*(\d{1,2})\s*月\s*(?:到|至|~|～|—|－|-)\s*(\d{1,2})\s*月/g
  let rms
  while ((rms = relMonthSpanRe.exec(text)) !== null) {
    const y = yearFromWord(rms[1], today)
    const m1 = Number(rms[2])
    const m2 = Number(rms[3])
    const a = makeDate(y, m1, 1)
    const b = makeDate(y, m2, 1)
    if (!a || !b) continue
    const start = a.getTime() <= b.getTime() ? startOfMonth(y, m1) : startOfMonth(y, m2)
    const end = a.getTime() <= b.getTime() ? endOfMonth(y, m2) : endOfMonth(y, m1)
    add(95, rms.index, {
      type: 'custom',
      startDay: start,
      endDay: end,
      monthKey: '',
      label: `${start.replace(/-/g, '/')} 至 ${end.replace(/-/g, '/')}`,
      explicit: true
    })
  }

  /* ------------------------------------------------ 相对日 / 周 / 月 / 年 */

  const relDayOfMonthRe = /(本月|这个月|上个月|上月)\s*(\d{1,2})\s*[日号]/g
  let rdm
  while ((rdm = relDayOfMonthRe.exec(text)) !== null) {
    const isPrev = rdm[1] === '上个月' || rdm[1] === '上月'
    const base = new Date(today.getFullYear(), today.getMonth() + (isPrev ? -1 : 0), 1)
    const date = makeDate(base.getFullYear(), base.getMonth() + 1, Number(rdm[2]))
    add(93, rdm.index, date ? dayResult(date) : null)
  }

  if (/前天/.test(text)) add(92, text.indexOf('前天'), dayResult(addDays(today, -2)))
  if (/昨天|昨日/.test(text)) add(92, firstIndex(text, ['昨天', '昨日']), dayResult(addDays(today, -1)))
  if (/今天|今日|当天/.test(text)) add(92, firstIndex(text, ['今天', '今日', '当天']), dayResult(today))

  if (/本周|这周|这星期|本星期/.test(text)) {
    const monday = addDays(today, -((today.getDay() + 6) % 7))
    add(92, firstIndex(text, ['本周', '这周', '这星期', '本星期']), spanResult(monday, today, 'week'))
  }
  if (/上周|上个星期|上星期/.test(text)) {
    const monday = addDays(today, -((today.getDay() + 6) % 7) - 7)
    add(90, firstIndex(text, ['上周', '上个星期', '上星期']), spanResult(monday, addDays(monday, 6), 'week'))
  }

  if (/本月|这个月|当月/.test(text)) {
    add(92, firstIndex(text, ['本月', '这个月', '当月']), monthResult(today.getFullYear(), today.getMonth() + 1))
  }
  if (/上个月|上月/.test(text)) {
    const d = new Date(today.getFullYear(), today.getMonth() - 1, 1)
    add(90, firstIndex(text, ['上个月', '上月']), monthResult(d.getFullYear(), d.getMonth() + 1))
  }

  if (/今年|本年/.test(text)) add(88, firstIndex(text, ['今年', '本年']), yearResult(today.getFullYear()))
  if (/去年|上年|上一年/.test(text)) {
    add(86, firstIndex(text, ['去年', '上年', '上一年']), yearResult(today.getFullYear() - 1))
  }
  if (/前年/.test(text)) add(86, text.indexOf('前年'), yearResult(today.getFullYear() - 2))

  /* ------------------------------------------------ 最近 N 天 / 周 / 月 / 年 */

  const halfRecentRe = /(?:最近|近|过去)\s*(半年)/g
  let hr
  while ((hr = halfRecentRe.exec(text)) !== null) {
    const start = new Date(today.getFullYear(), today.getMonth() - 6, today.getDate() + 1)
    add(89, hr.index, spanResult(start, today, 'custom'))
  }

  const recentRe = /(?:最近|近|过去)\s*(\d+|[一二两三四五六七八九十]+)\s*(天|日|周|星期|个?月|年)/g
  let rm
  while ((rm = recentRe.exec(text)) !== null) {
    const n = cnToNumber(rm[1])
    if (!n || n <= 0) continue
    const unit = rm[2]
    let start
    if (/天|日/.test(unit)) {
      start = addDays(today, -(n - 1))
    } else if (/周|星期/.test(unit)) {
      start = addDays(today, -(n * 7 - 1))
    } else if (/月/.test(unit)) {
      start = new Date(today.getFullYear(), today.getMonth() - n, today.getDate() + 1)
    } else {
      start = new Date(today.getFullYear() - n, today.getMonth(), today.getDate() + 1)
    }
    add(89, rm.index, spanResult(start, today, 'custom'))
  }

  /* ------------------------------------------------ 无年份月份 */

  const noYearMonthRe = /(\d{1,2})\s*月/g
  let ym
  while ((ym = noYearMonthRe.exec(text)) !== null) {
    const m = Number(ym[1])
    if (m < 1 || m > 12) continue
    // 「11月11日」这种已经被上面的日期规则处理；这里只补「单说某个月」
    const y = m > today.getMonth() + 1 ? today.getFullYear() - 1 : today.getFullYear()
    add(74, ym.index, monthResult(y, m))
  }

  /* ------------------------------------------------ 绝对年份 */

  const yearRe = /(\d{4})\s*年/g
  let yr
  while ((yr = yearRe.exec(text)) !== null) {
    add(70, yr.index, yearResult(Number(yr[1])))
  }

  /* ------------------------------------------------ 选择优先级最高的 */

  candidates.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority
    return a.index - b.index
  })

  if (candidates.length > 0) {
    return candidates[0].result
  }

  return currentMonthResult(today)
}

/** 季度数字（1~4 / 一~四） */
function cmDigit(raw) {
  const s = String(raw || '')
  if (/^[1-4]$/.test(s)) return Number(s)
  const map = { 一: 1, 二: 2, 三: 3, 四: 4 }
  return map[s] || 0
}
