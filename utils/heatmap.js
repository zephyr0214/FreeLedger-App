/**
 * 年度热力图的纯计算工具（个人信息页）
 *
 * ★ 为什么放在 utils ★
 *   格子怎么排、颜色分几档全是纯函数逻辑，可以脱离页面用 Node 测试；
 *   组件只负责画。项目里月历/图表的等级计算也都在 utils 层。
 */

/** 两位补零 */
function pad2(n) {
  return String(n).padStart(2, '0')
}

/**
 * 一年的每日支出分位数阈值（动态范围）
 *
 * ★ 为什么每年重新算，而不是固定金额档位 ★
 *   用户有的年份天天几百、有的年份只有零星几笔几十块；
 *   固定档位（如 100/500/1000）会让某些年份整片同色，热力图失去意义。
 *   按当年「有支出的日子」取 25/50/75/95 分位，颜色深浅始终能分出层次。
 *
 * @param {Object<string,{expense:number}>} dayData 按日汇总
 * @returns {number[]} [t1,t2,t3,t4]，没有支出时全是 0
 */
export function heatThresholds(dayData) {
  const values = Object.values(dayData || {})
    .map((d) => Number(d && d.expense) || 0)
    .filter((v) => v > 0)
    .sort((a, b) => a - b)

  if (values.length === 0) return [0, 0, 0, 0]

  /*
   * 最近秩法取分位：ceil(N*p)-1
   *   4 个值 [100,200,300,400] → [100,200,300,400]，
   *   每个有支出的日子都能落在 1~4 档里；
   *   写成 floor(N*p) 会在 N=4 时取到第二个值，首尾两档永远用不上。
   */
  const pick = (p) => values[Math.max(0, Math.ceil(values.length * p) - 1)]
  return [pick(0.25), pick(0.5), pick(0.75), pick(0.95)]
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
 * 生成某一年热力图的「周列」数据（GitHub 贡献图样式）
 *
 * ★ 布局 ★
 *   一列 = 一周（周一~周日），一共 53 列左右；
 *   行 = 星期几，所以任意一天的「上下」位置固定，跨月也能连成一片。
 *   月份标签挂在「包含 1 号的那一列」上，由组件绝对定位画在列头。
 *
 * ★ 动态范围（用户要求）★
 *   · 选中今年：只生成到「今天」，最后一周里今天之后的格子标成 future（透明）；
 *   · 选中往年：画到 12 月 31 日，最后一周里跨到下一年的格子标成 out（透明）；
 *   · 选中未来年份：返回空数组。
 *
 * ★ 第一周可能带上去年 12 月 ★
 *   1 月 1 日不是周一时，网格从上一年的周一补起；
 *   这些格子 inYear = false，组件画成透明，保持 7 行对齐。
 *
 * @param {number} year
 * @param {Object<string,{expense:number,income?:number,count?:number}>} dayData
 * @param {Date} today 可注入，便于测试
 * @returns {Array<{label:string, cells:Array<{key:string,day:number,expense:number,count:number,level:number,inYear:boolean,future:boolean}>}>}
 */
export function buildYearHeatWeeks(year, dayData, today = new Date()) {
  const y = Number(year)
  if (!Number.isFinite(y) || y <= 0) return []

  const nowY = today.getFullYear()
  if (y > nowY) return []

  const thresholds = heatThresholds(dayData)
  const start = new Date(y, 0, 1)
  const end = y === nowY
    ? new Date(nowY, today.getMonth(), today.getDate())
    : new Date(y, 11, 31)

  /*
   * 周一作为一周的第一天：
   * getDay() 里周日 = 0，转成「周一 = 0」需要 (day + 6) % 7。
   * 1 月 1 日不是周一时，网格往前补几天到那个周一。
   */
  const offset = (start.getDay() + 6) % 7
  const gridStart = new Date(y, 0, 1 - offset)

  const totalDays = Math.floor((end - gridStart) / 86400000) + 1
  const weekCount = Math.ceil(totalDays / 7)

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
      const inYear = date.getFullYear() === y
      const future = date.getTime() > end.getTime()

      /*
       * 月份标签只认「已经发生的日子」：
       * 今年最后一周可能已经跨进 12 月，但今天还在 11 月，
       * 这时不能提前标出一个「12月」。
       */
      if (inYear && !future && date.getMonth() !== lastMonth) {
        lastMonth = date.getMonth()
        // 月份标签只挂一次；同一个月跨了几列也只标在第一列
        if (!label) label = `${lastMonth + 1}月`
      }

      const key = inYear
        ? `${y}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
        : `out-${w}-${d}`
      const v = inYear ? (dayData && dayData[key]) || null : null
      const expense = Number(v && v.expense) || 0

      cells.push({
        key,
        day: inYear ? date.getDate() : 0,
        expense,
        count: Number(v && v.count) || 0,
        /*
         * 去年补齐的格子和今年未来日期都不着色：
         * 前者会让「2026 年」的图里出现 2025-12 的支出，后者是还没发生的日子。
         */
        level: (inYear && !future) ? heatLevelOf(expense, thresholds) : 0,
        inYear,
        future
      })
    }

    weeks.push({ label, cells })
  }

  return weeks
}

/** 某一年按日汇总里的支出总额（分） */
export function yearHeatTotal(dayData) {
  let sum = 0
  for (const d of Object.values(dayData || {})) {
    sum += Number(d && d.expense) || 0
  }
  return sum
}
