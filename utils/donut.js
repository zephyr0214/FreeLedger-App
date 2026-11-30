import { svgToDataUri } from './chart.js'

/**
 * 环形图（donut）SVG 构建工具。
 *
 * ★ 为什么不用 conic-gradient ★
 *   CSS conic-gradient 只能画纯色分段，无法在上面标注文字。
 *   需求是「环形图用引导线直接显示每个部分的名称和占比」，
 *   所以改用 SVG：每个扇区一条引导线，末端写「名称 占比%」。
 *
 * ★ 为什么是纯函数 ★
 *   与 utils/chart.js 的折线图工具同构：几何计算放这里，页面只负责渲染。
 *   这样能被 scripts/*.mjs 直接单测，不用起 App。
 *
 * ★ 布局约定 ★
 *   viewBox 是 300×180，圆心在 (150, 90)。
 *   环外半径 62、环内半径 44（环宽 18）。
 *   引导线是**直线**：从扇区外缘（r=64）直接连到标签行，末端文字留 gap。
 *   起始角 330°（11 点钟），顺时针由占比大到小绘制。
 *   上下左右都要留出文字空间，所以 viewBox 比环大一圈。
 */

/** 环的几何（viewBox 单位） */
export const DONUT_GEOM = {
  cx: 150,
  cy: 90,
  rOuter: 62,
  rInner: 44,
  /** 引导线起点半径（紧贴环外缘） */
  leadFrom: 64,
  /**
   * 计算标签理想 y 时用的半径。
   * 72 而非 82：起始角改到 11 点钟（330°）后，一侧可能集中更多标签，
   * 理想 y 跨度 = 2×labelR，必须 < 可用竖向范围（156）才夹得回来。
   * 72×2 = 144 < 156，留出余量。
   */
  labelR: 72,
  /**
   * 起始角（度，0=顶部，顺时针）。
   * 330° = 11 点钟方向。用户要求「从 11 点钟开始，顺时针由占比大到小绘制」。
   */
  startDeg: 330
}

/**
 * 把一个角度（度，0=顶部，顺时针）转成 viewBox 坐标的单位向量方向。
 * SVG 的 y 轴向下，所以：
 *   x = cx + r * sin(deg)
 *   y = cy - r * cos(deg)
 * 这样 0° 在顶部、90° 在右侧、180° 在底部、270° 在左侧。
 */
function polar(cx, cy, r, deg) {
  const rad = (deg * Math.PI) / 180
  return {
    x: cx + r * Math.sin(rad),
    y: cy - r * Math.cos(rad)
  }
}

/**
 * 环形扇区的 SVG path（两个同心圆弧 + 两端连线）。
 * 从 startDeg 到 endDeg（顺时针）。
 */
function donutSectorPath(g, startDeg, endDeg) {
  const { cx, cy, rOuter, rInner } = g
  const s1 = polar(cx, cy, rOuter, startDeg)
  const e1 = polar(cx, cy, rOuter, endDeg)
  const s2 = polar(cx, cy, rInner, endDeg)
  const e2 = polar(cx, cy, rInner, startDeg)
  const large = endDeg - startDeg > 180 ? 1 : 0

  return [
    `M ${s1.x} ${s1.y}`,
    `A ${rOuter} ${rOuter} 0 ${large} 1 ${e1.x} ${e1.y}`,
    `L ${s2.x} ${s2.y}`,
    `A ${rInner} ${rInner} 0 ${large} 0 ${e2.x} ${e2.y}`,
    'Z'
  ].join(' ')
}

/**
 * 标签排布参数。
 *
 * ★ 为什么是「左右两列」★
 *   之前按扇区角度把文字散落在圆周边（start/end/middle 三种锚点混用），
 *   标签跟着角度浮动、起点参差，看着像一圈蛛网 —— 这就是「丑」的根源。
 *
 *   改成两列：右半侧的标签统一从 colRightX 左对齐，
 *   左半侧的标签统一到 colLeftX 右对齐，
 *   竖向按等距排布。视觉上是一左一右两条整齐的列表，最耐看。
 */
export const DONUT_LABEL = {
  /** 右列文字的起始 x（text-anchor=start） */
  colRightX: 226,
  /** 左列文字的结束 x（text-anchor=end） */
  colLeftX: 74,
  /** 相邻标签的最小竖向间距（viewBox 单位） */
  minGap: 16,
  /** 标签字号 */
  fontSize: 10,
  /** 占比低于这个值就不标注（用户要求：低于 1% 不显示） */
  minPct: 1,
  /** 标签可用的竖向范围（留出上下边距，别贴 viewBox 边） */
  minY: 12,
  maxY: 168,
  /** 引导线端点与文字之间留的空隙 */
  gap: 4,
  /** 文字距离 viewBox 左右边缘的安全边距 */
  edgePadding: 2
}

/**
 * 转义 XML 特殊字符。
 *
 * ★ 分类名是用户输入 ★
 *   含 & / < / > 时直接拼进 <text> 会让 SVG 解析失败，
 *   整张环形图变成空白。统计页的标签必须走这里。
 */
function escapeXml(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 近似字宽：空格很窄，英文/数字按 0.55 个字号，中文按 1 个字号 */
function charWidth(ch, fontSize) {
  if (ch === ' ') return fontSize * 0.3
  return /[\x00-\xff]/.test(ch) ? fontSize * 0.55 : fontSize
}

function measureText(s, fontSize) {
  let w = 0
  for (const ch of String(s)) w += charWidth(ch, fontSize)
  return w
}

/**
 * 按「实际可用宽度」截断标签，超出部分在**末尾**用「…」省略。
 *
 * ★ 为什么不能只按字数截 ★
 *   右列从 226 开始、左列到 74 结束，各自只有约 72 个 viewBox 单位；
 *   「水电燃气费 12.3%」这种名字 + 占比一旦超出，
 *   SVG 会直接在 viewBox 边缘把文字裁掉 —— 左列左边被切、右列右边被切，
 *   用户看到的就像是「名字两边都被截断」。
 *   改成先算「占比 + 空格 + …」占多宽，再把名字按剩余宽度截，
 *   保证整段文字一定落在画布内，而且省略号永远在名字末尾。
 *
 * @param {string} name 分类名
 * @param {string} pctText 占比文本（如 '12.3%'）
 * @param {number} maxWidth 这一列可用的横向宽度（viewBox 单位）
 * @param {number} fontSize 字号
 * @returns {string} 可直接放进 <text> 的完整标签
 */
function fitLabel(name, pctText, maxWidth, fontSize) {
  const raw = String(name || '')
  const pct = String(pctText || '')
  const full = `${raw} ${pct}`.trim()
  if (measureText(full, fontSize) <= maxWidth) return full

  const ell = '…'
  const reserve = measureText(` ${pct}`, fontSize) + measureText(ell, fontSize)
  let out = ''
  let used = 0
  for (const ch of raw) {
    const w = charWidth(ch, fontSize)
    if (used + w + reserve > maxWidth) break
    out += ch
    used += w
  }
  // 名字连一个字都放不下时只保留占比，绝不把占比也裁掉
  if (!out) return pct
  return `${out}${ell} ${pct}`
}

/**
 * 计算一列标签的竖向位置。
 *
 * 标签贴着各自扇区的径向位置（idealY），只有在挨得太近时才向下微调，
 * 保证相邻间距 >= minGap。
 *
 * ★ 为什么不做「等距重排」★
 *   等距会把标签挪到与扇区无关的行，引导线就必然彼此交叉 ——
 *   试过等距版本，几何检测出来 3 对交叉，比原来更乱。
 *   贴着径向位置+微调，标签上下顺序与扇区在圆周上的顺序一致，
 *   引导线不交叉，这才是「整齐」的真正来源。
 *   代价是列内间距不绝对均匀，但不会重叠，也不会打结。
 *
 * @param {Array<{idealY:number}>} items 该列的标签
 * @returns {number[]} 与 items 同序的 y 值
 */
function stackColumn(items) {
  const L = DONUT_LABEL
  const n = items.length
  if (n === 0) return []

  // 记录原始下标，按理想 y 排序（保持扇区顺序，不会乱序）
  const order = items.map((_, i) => i).sort((a, b) => items[a].idealY - items[b].idealY)
  const ys = new Array(n)

  // 依次向下推挤，保证间距
  let prev = null
  for (const i of order) {
    let y = items[i].idealY
    if (prev !== null && y - prev < L.minGap) y = prev + L.minGap
    ys[i] = y
    prev = y
  }

  // 整体夹回可用范围（平移不改变间距，不会重新引入重叠）
  let top = Math.min(...ys)
  let bottom = Math.max(...ys)
  if (top < L.minY) {
    const d = L.minY - top
    for (let i = 0; i < n; i++) ys[i] += d
    bottom += d
  }
  if (bottom > L.maxY) {
    const d = bottom - L.maxY
    for (let i = 0; i < n; i++) ys[i] -= d
  }

  return ys
}

/**
 * 把要标注的扇区排成左右两列，返回每条直线引导线与文字的位置。
 *
 * ★ 引导线为什么是直线 ★
 *   用户要求「引导线为直线」：从环边缘直接连到标签那一行，不再中途拐弯。
 *   因为同一列标签的 y 与扇区极角都单调变化（见 stackColumn 的排序），
 *   直线两端（环边缘、标签行）的上下顺序一致，两两不会交叉。
 *
 * @param {Array<{name:string,pct:number,mid:number}>} sectors 需要标注的扇区
 * @param {object} g 环形几何
 * @returns {Array<{p1:{x,y},p2:{x,y},text:string,x:number,y:number,anchor:'start'|'end'}>}
 */
function layoutLabels(sectors, g) {
  const L = DONUT_LABEL
  const right = []
  const left = []

  for (const s of sectors) {
    const rad = (s.mid * Math.PI) / 180
    // sin >= 0 归右列，否则左列（顶部/底部扇区也归到就近的一侧）
    const side = Math.sin(rad) >= 0 ? 'right' : 'left'
    const idealY = polar(g.cx, g.cy, g.labelR, s.mid).y
    const entry = {
      sector: s,
      idealY,
      p1: polar(g.cx, g.cy, g.leadFrom, s.mid),
      toX: side === 'right' ? L.colRightX - L.gap : L.colLeftX + L.gap
    }
    ;(side === 'right' ? right : left).push(entry)
  }

  const out = []

  for (const [items, anchor, textX] of [
    [right, 'start', L.colRightX],
    [left, 'end', L.colLeftX]
  ]) {
    const ys = stackColumn(items)
    /*
     * 这一列文字可用宽度（viewBox 是 300 宽）：
     *   右列从 colRightX 写到右边缘；左列从左边距写到 colLeftX。
     *   名字按这个宽度截断，保证省略号后整段文字仍在画布内。
     */
    const maxWidth = anchor === 'start'
      ? 300 - L.colRightX - L.edgePadding
      : L.colLeftX - L.edgePadding
    items.forEach((it, i) => {
      const y = ys[i]
      out.push({
        p1: it.p1,
        // 直线终点：标签行（水平方向与文字留 gap）
        p2: { x: it.toX, y },
        text: escapeXml(fitLabel(
          it.sector.name,
          `${it.sector.pct}%`,
          maxWidth,
          L.fontSize
        )),
        x: textX,
        y,
        anchor
      })
    })
  }

  return out
}

/**
 * 把环形图数据构建成 SVG 字符串。
 *
 * @param {Array<{name:string,amount:number,color:string}>} items
 *   按占比从大到小排好。amount 是金额（分），用于算占比。
 * @param {object} opts
 *   total   总金额（分），用于算百分比；缺省用 items 之和
 *   topN    最多标注前几个扇区（其余不画标注，只画环段）
 *   textColor  文字颜色
 *   leadColor  引导线颜色
 *   gapDeg  扇区之间的间隙（度），默认 1.2，让相邻块边界清晰
 *   showLead 是否画引导线+文字（默认 true）
 * @returns {string} SVG 字符串（不含 data: 前缀）
 */
export function buildDonutSvg(items = [], opts = {}) {
  const {
    total: rawTotal,
    topN = 8,
    textColor = '#666666',
    leadColor = '#B8BEC7',
    gapDeg = 1.2,
    showLead = true
  } = opts
  const g = DONUT_GEOM

  const list = (items || [])
    .filter((x) => Number(x.amount) > 0)
    // ★ 按占比从大到小排好，保证「顺时针由占比大到小绘制」 ★
    .sort((a, b) => Number(b.amount) - Number(a.amount))
  if (list.length === 0) return ''

  /*
   * ★ total 的两种语义 ★
   *   total === 0  → 调用方明确说「没有金额」，返回空（无数据）
   *   total == null → 调用方没传，用 items 之和兜底
   */
  let total
  if (rawTotal !== undefined && rawTotal !== null) {
    total = Number(rawTotal)
    if (total <= 0) return ''
  } else {
    total = list.reduce((acc, x) => acc + Number(x.amount), 0)
    if (!total) return ''
  }

  const parts = []
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 180" width="300" height="180">`
  )

  // 累计角度（从 11 点钟 = 330° 开始，顺时针）
  let accDeg = g.startDeg
  const sectors = []

  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    const pct = (Number(item.amount) / total) * 100
    const sweep = (pct / 100) * 360

    const start = accDeg + gapDeg / 2
    const end = accDeg + sweep - gapDeg / 2
    const mid = (start + end) / 2
    accDeg += sweep

    sectors.push({
      color: item.color,
      pct: Math.round(pct * 10) / 10,
      name: item.name,
      start,
      end,
      mid,
      // 极小扇区（小于间隙）无法画出，跳过不画，避免负 sweep 产生怪异 path
      valid: end - start > 0.01,
      // 前 topN 个、且占比 >= 1% 才标注（低于 1% 的块太小，标了只会挤）
      label: showLead && i < topN && pct >= DONUT_LABEL.minPct
    })
  }

  // 画环段（start/end 用原始累计角：polar 对任意角都成立，
  // large-arc 由真实 sweep 决定，跨 360° 也能正确画）
  for (const s of sectors) {
    if (!s.valid) continue
    parts.push(
      `<path d="${donutSectorPath(g, s.start, s.end)}" fill="${s.color}"/>`
    )
  }

  // 画引导线 + 文字（左右两列对齐，引导线是直线）
  if (showLead) {
    const labels = layoutLabels(sectors.filter((s) => s.label), g)
    const fontSize = DONUT_LABEL.fontSize

    for (const l of labels) {
      // 直线：环边缘 → 标签行
      parts.push(
        `<line x1="${l.p1.x}" y1="${l.p1.y}" x2="${l.p2.x}" y2="${l.p2.y}" ` +
        `stroke="${leadColor}" stroke-width="1" stroke-linecap="round"/>`
      )
      parts.push(
        `<text x="${l.x}" y="${l.y}" fill="${textColor}" ` +
        `font-size="${fontSize}" font-family="-apple-system, 'PingFang SC', sans-serif" ` +
        `text-anchor="${l.anchor}" dominant-baseline="middle">${l.text}</text>`
      )
    }
  }

  parts.push('</svg>')
  return parts.join('')
}

/**
 * 便捷封装：直接生成 data URI（供 <image :src> 用）。
 */
export function donutToDataUri(items, opts) {
  const svg = buildDonutSvg(items, opts)
  if (!svg) return ''
  return svgToDataUri(svg)
}
