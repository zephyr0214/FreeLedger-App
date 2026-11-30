/**
 * 矩形树图（treemap）布局工具
 *
 * ★ 和环形图并列的另一种「分类占比」画法 ★
 *   环形图看的是「比例」，但小占比的分类挤成细线看不清；
 *   矩形树图用面积表达金额，大块一目了然，适合「哪几类最花钱」。
 *   两者共用同一份统计数据，组件管理里按面板选择。
 *
 * ★ 为什么只算布局、不生成 SVG ★
 *   上一版把整张图塞进固定 300×180 的 SVG，宽高比例是写死的，
 *   手机上文字被缩得很小，换到大屏又会被放大。
 *   现在布局算法输出**像素矩形**，由 components/TreemapChart.vue
 *   用普通 view 绝对定位渲染：
 *     · 宽高跟着卡片实际尺寸走（真正自适应）；
 *     · 文字用 rpx 控制，不受 SVG 整体缩放影响；
 *     · 点按 / 省略号交给 CSS，和全 App 其它文本行为一致。
 *
 * ★ 算法是 squarified（方形化）★
 *   先按金额从大到小排序，每次尝试把下一块并入当前行，
 *   直到行内长宽比变差为止 —— 切出来的矩形接近正方形，
 *   不会出现一根根细长条。
 */

/** 默认最多画几块（其余合并成「其他」，方块太小文字放不下） */
export const TREEMAP_MAX_TILES = 10

/** 名称最多保留几个字（组件里还有 CSS 省略号兜底） */
const MAX_NAME_LEN = 8

/* ---------------------------------------------------- 工具 */

/** 文字颜色按底色亮度决定 */
export function treemapTextColor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''))
  if (!m) return '#ffffff'
  const n = parseInt(m[1], 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  // 感知亮度（0~255）：浅底用深字，深底用白字
  const lum = 0.299 * r + 0.587 * g + 0.114 * b
  return lum > 165 ? '#1f2329' : '#ffffff'
}

/** 只接受 #RRGGBB；非法颜色退回中性灰 */
export function treemapSafeColor(hex) {
  const s = String(hex || '')
  return /^#?[0-9a-f]{6}$/i.test(s) ? (s.startsWith('#') ? s : `#${s}`) : '#B8BEC7'
}

function clipName(name, maxChars) {
  const s = String(name || '')
  const n = Math.max(1, maxChars)
  if (s.length <= n) return s
  return `${s.slice(0, Math.max(1, n - 1))}…`
}

/* ---------------------------------------------------- squarified 布局 */

function sumValues(row) {
  return row.reduce((s, r) => s + r.value, 0)
}

/**
 * 一行（一个 strip）的最差长宽比。
 * 越小说明越接近正方形，用来决定「是否把下一块并进来」。
 */
function worstRatio(row, side) {
  const sum = sumValues(row)
  if (sum <= 0) return Infinity
  const max = Math.max(...row.map((r) => r.value))
  const min = Math.min(...row.map((r) => r.value))
  return Math.max((side * side * max) / (sum * sum), (sum * sum) / (side * side * min))
}

/**
 * 把一行铺进剩余矩形的短边一侧，返回剩下的矩形。
 * rect 宽 >= 高时，这一行是左侧竖条；否则是顶部横条。
 */
function layoutRow(row, rect, out) {
  const rowSum = sumValues(row)
  if (rowSum <= 0) return rect

  if (rect.w >= rect.h) {
    const colW = rowSum / rect.h
    let y = rect.y
    for (const item of row) {
      const h = (item.value / rowSum) * rect.h
      out.push({ ...item, x: rect.x, y, w: colW, h })
      y += h
    }
    return { x: rect.x + colW, y: rect.y, w: rect.w - colW, h: rect.h }
  }

  const rowH = rowSum / rect.w
  let x = rect.x
  for (const item of row) {
    const w = (item.value / rowSum) * rect.w
    out.push({ ...item, x, y: rect.y, w, h: rowH })
    x += w
  }
  return { x: rect.x, y: rect.y + rowH, w: rect.w, h: rect.h - rowH }
}

/**
 * squarified treemap。
 *
 * @param {Array<{value:number}>} items 已含面积权重（不是金额，调用方先缩放）
 * @param {number} width
 * @param {number} height
 * @returns {Array<{x:number,y:number,w:number,h:number}>} 与 items 同序的矩形
 */
export function squarify(items, width, height) {
  const list = (items || [])
    .map((it) => ({ ...it, value: Number(it.value) || 0 }))
    .filter((it) => it.value > 0)
    .sort((a, b) => b.value - a.value)
  if (list.length === 0) return []

  const total = sumValues(list)
  const area = width * height
  const scaled = list.map((it) => ({ ...it, value: (it.value / total) * area }))

  const out = []
  let rect = { x: 0, y: 0, w: width, h: height }
  let row = []
  let i = 0

  while (i < scaled.length) {
    const side = Math.min(rect.w, rect.h)
    if (side <= 0) break

    if (row.length === 0) {
      row.push(scaled[i])
      i++
      continue
    }

    const current = worstRatio(row, side)
    const next = worstRatio(row.concat(scaled[i]), side)
    if (next <= current) {
      row.push(scaled[i])
      i++
    } else {
      rect = layoutRow(row, rect, out)
      row = []
    }
  }
  if (row.length > 0) layoutRow(row, rect, out)

  return out
}

/* ---------------------------------------------------- 组件用瓦片 */

/**
 * 把统计数据算成可以直接渲染的瓦片（像素坐标）。
 *
 * @param {Array<{name:string,amount:number,color:string}>} items
 * @param {object} opts
 *   width/height  容器实际像素尺寸（由组件测量后传入，真正自适应）
 *   total         合计金额（分）；缺省用 items 之和
 *   maxTiles      最多几块（默认 10，超出合并成「其他」）
 * @returns {Array<{
 *   key:string,name:string,color:string,amount:number,
 *   x:number,y:number,w:number,h:number,
 *   pct:number,pctText:string,textColor:string,
 *   showName:boolean,showPct:boolean
 * }>}
 */
export function buildTreemapTiles(items = [], opts = {}) {
  const width = Number(opts.width) || 0
  const height = Number(opts.height) || 0
  if (width <= 0 || height <= 0) return []

  const src = (items || [])
    .map((it) => ({
      name: String(it.name || ''),
      amount: Number(it.amount) || 0,
      color: treemapSafeColor(it.color)
    }))
    .filter((it) => it.amount > 0)
    .sort((a, b) => b.amount - a.amount)

  if (src.length === 0) return []

  const total = opts.total !== undefined && opts.total !== null && Number(opts.total) > 0
    ? Number(opts.total)
    : src.reduce((s, it) => s + it.amount, 0)
  if (!total) return []

  /*
   * 超过上限时，前 maxTiles-1 块保留，剩下的合并成「其他」。
   * 小方块连名字都放不下，画出来只是一片噪声，不如合成一块。
   */
  let list = src
  const cap = Math.max(1, Math.floor(opts.maxTiles) || TREEMAP_MAX_TILES)
  if (src.length > cap) {
    const head = src.slice(0, cap - 1)
    const rest = src.slice(cap - 1)
    const restAmount = rest.reduce((s, it) => s + it.amount, 0)
    list = head.concat({ name: '其他', amount: restAmount, color: '#C9CED6' })
  }

  const rects = squarify(
    list.map((it) => ({ ...it, value: it.amount })),
    width,
    height
  )

  // 1.5px 的缝隙让相邻色块边界清楚，深浅色下都不会糊成一片
  const gap = 1.5

  return rects.map((r, i) => {
    const w = Math.max(0, r.w - gap)
    const h = Math.max(0, r.h - gap)
    const pct = Math.round((r.amount / total) * 1000) / 10
    const pctText = Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1)}%`
    /*
     * 文字：块太小就只上色不写字。
     * 字数按宽度估算（中文约等于字号宽），组件里再叠一层 CSS 省略号。
     */
    const maxChars = Math.min(MAX_NAME_LEN, Math.max(1, Math.floor((w - 6) / 10)))
    return {
      key: `${i}-${r.name}`,
      name: clipName(r.name, maxChars),
      color: r.color,
      amount: r.amount,
      x: r.x + gap / 2,
      y: r.y + gap / 2,
      w,
      h,
      pct,
      pctText,
      textColor: treemapTextColor(r.color),
      showName: w >= 24 && h >= 12,
      showPct: w >= 34 && h >= 28
    }
  })
}
