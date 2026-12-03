/**
 * 折线图的几何计算 —— 纯函数，组件与测试共用
 *
 * 单独放一个文件是为了能直接跑单测：
 * .vue 里的 setup 不好在 Node 里直接跑。
 */

/**
 * 纵轴范围
 *
 * ★ 必须包含 0 ★
 *   数据全为正时，下界取 0 —— 否则曲线贴着底边，
 *   看起来像「资产一直没变」，看不出波动。
 *   全为负时，上界取 0。
 *
 * @param {Array<number>} values
 * @returns {{min:number, max:number}}
 */
export function calcBounds(values = []) {
  if (values.length === 0) return { min: 0, max: 0 }

  let min = Math.min(...values)
  let max = Math.max(...values)
  if (min > 0) min = 0
  if (max < 0) max = 0
  if (min === max) {
    // 全是同一个值，给点余量避免除以 0
    max = min + 1
  }
  return { min, max }
}

/**
 * 每个数据点的坐标
 *
 * @param {Array<{day:string,total:number}>} points
 * @param {object} opts { width, height, padTop, padBottom }
 * @returns {Array<{x:number,y:number,value:number,day:string,index:number}>}
 */
export function calcCoords(points = [], opts = {}) {
  const width = opts.width || 300
  const height = opts.height || 100
  const padTop = opts.padTop === undefined ? 8 : opts.padTop
  const padBottom = opts.padBottom === undefined ? 6 : opts.padBottom

  if (!points || points.length === 0) return []

  const values = points.map((p) => Number(p.total) || 0)
  const { min, max } = calcBounds(values)
  const range = max - min || 1
  const usableH = height - padTop - padBottom
  const n = points.length

  return points.map((p, i) => {
    const v = Number(p.total) || 0
    const x = n === 1 ? 0 : (i / (n - 1)) * width
    const y = padTop + (1 - (v - min) / range) * usableH
    return { x, y, value: v, day: p.day, index: i }
  })
}

/**
 * 0 值基线的 y 坐标（数据跨越 0 时才有，否则 null）
 */
export function calcZeroY(bounds, opts = {}) {
  const height = opts.height || 100
  const padTop = opts.padTop === undefined ? 8 : opts.padTop
  const padBottom = opts.padBottom === undefined ? 6 : opts.padBottom

  const { min, max } = bounds
  if (min >= 0 || max <= 0) return null

  const range = max - min || 1
  const usableH = height - padTop - padBottom
  return padTop + (1 - (0 - min) / range) * usableH
}

/**
 * 折线路径（直线，不用贝塞尔曲线）
 *
 * ★ 为什么改成直线 ★
 *   用户要求「不要圆滑的折线图了，就直线折线图就行」。
 *   直线的好处是每个数据点的位置一眼能对上，
 *   不会因为平滑插值而「看起来」在两个点之间多出了波动。
 *
 * @param {Array<{x:number,y:number}>} coords
 * @returns {string} SVG path 的 d 属性
 */
export function calcLinePath(coords = []) {
  if (!coords || coords.length < 2) return ''
  let d = `M ${coords[0].x} ${coords[0].y}`
  for (let i = 1; i < coords.length; i++) {
    d += ` L ${coords[i].x} ${coords[i].y}`
  }
  return d
}

/**
 * 平滑曲线路径（单调三次 Hermite，Fritsch–Carlson）
 *
 * ★ 为什么不用普通 Catmull-Rom ★
 *   Catmull-Rom 的控制点由前后两点直接外推，遇到「0 → 高值」这种
 *   相邻段斜率变化很大的数据会过冲：曲线先向下凹到 0 以下再上去。
 *   资产趋势的 0 是真实基线，凹到 0 以下看起来像「资产变成了负数」。
 *
 *   Fritsch–Carlson 会对每个切线下手：
 *     · 相邻斜率异号（局部最高/最低）→ 切线归 0
 *     · 切线过陡（α²+β² > 9）→ 按比例缩回
 *   这样每一段都保持单调，三次贝塞尔的控制点不会越过两端点，
 *   曲线只会「圆润」，不会凭空多出一段低于 0 的波动。
 *
 * @param {Array<{x:number,y:number}>} coords
 * @returns {string} SVG path 的 d 属性
 */
export function calcSmoothPath(coords = []) {
  if (!coords || coords.length < 2) return ''
  if (coords.length === 2) {
    return `M ${coords[0].x} ${coords[0].y} L ${coords[1].x} ${coords[1].y}`
  }

  const n = coords.length
  const h = []
  const delta = []
  for (let i = 0; i < n - 1; i++) {
    const dx = (coords[i + 1].x - coords[i].x) || 1
    h.push(dx)
    delta.push((coords[i + 1].y - coords[i].y) / dx)
  }

  // 初始切线：内部点取相邻斜率平均；端点直接沿用相邻斜率
  const m = new Array(n)
  m[0] = delta[0]
  m[n - 1] = delta[n - 2]
  for (let i = 1; i < n - 1; i++) {
    if (delta[i - 1] * delta[i] <= 0) {
      // 局部峰/谷：切线归 0，避免曲线冲过极值
      m[i] = 0
    } else {
      m[i] = (delta[i - 1] + delta[i]) / 2
    }
  }

  // Fritsch–Carlson 限制器：保证每段单调、不过冲
  for (let i = 0; i < n - 1; i++) {
    if (delta[i] === 0) {
      m[i] = 0
      m[i + 1] = 0
      continue
    }
    let a = m[i] / delta[i]
    let b = m[i + 1] / delta[i]
    if (a < 0) { m[i] = 0; a = 0 }
    if (b < 0) { m[i + 1] = 0; b = 0 }
    const s = a * a + b * b
    if (s > 9) {
      const t = 3 / Math.sqrt(s)
      m[i] = t * a * delta[i]
      m[i + 1] = t * b * delta[i]
    }
  }

  let d = `M ${coords[0].x} ${coords[0].y}`
  for (let i = 0; i < n - 1; i++) {
    const p1 = coords[i]
    const p2 = coords[i + 1]
    const c1x = p1.x + h[i] / 3
    const c1y = p1.y + (m[i] * h[i]) / 3
    const c2x = p2.x - h[i] / 3
    const c2y = p2.y - (m[i + 1] * h[i]) / 3
    d += ` C ${c1x} ${c1y}, ${c2x} ${c2y}, ${p2.x} ${p2.y}`
  }
  return d
}

/**
 * 把触摸位置换算成 viewBox 坐标
 *
 * ★ 用 clientX（相对视口）★
 *   clientX 是相对视口的坐标，boundingClientRect 返回的 left 也是视口坐标，
 *   两者相减就是元素内的位置 —— 跨平台都成立。
 *   而 touch.x 是相对「事件目标元素」的，
 *   事件落在哪个子元素上就相对哪个，不可靠
 *   （踩过的坑：手指按在图上的 <image> 时，touch.x 相对的是 image，
 *    算出来永远是 0，于是「一直只显示第一个点」）。
 *
 * @param {number} clientX 触摸点的视口坐标
 * @param {number} rectLeft 容器左边界（视口坐标）
 * @param {number} rectWidth 容器宽度
 * @param {number} vbWidth viewBox 宽度
 * @returns {number} viewBox 坐标（已夹在 0~vbWidth）
 */
export function clientXToChartX(clientX, rectLeft, rectWidth, vbWidth = 300) {
  if (typeof clientX !== 'number' || !Number.isFinite(clientX)) return 0
  if (!rectWidth || rectWidth <= 0) return 0

  const rel = clientX - rectLeft
  const x = (rel / rectWidth) * vbWidth
  if (!Number.isFinite(x)) return 0
  return Math.max(0, Math.min(vbWidth, x))
}

/**
 * 根据触摸位置找到最近的数据点
 *
 * 用户要求：「点要做到不显示出来，但是手触碰上去会显示日期和金额」。
 * 所以数据点默认隐藏，触摸时才在最近的那个点显示气泡。
 *
 * @param {number} touchX 触摸点的 x 坐标（与 coords 同一坐标系）
 * @param {Array<{x:number}>} coords
 * @returns {number} 命中的点下标；没有命中返回 -1
 */
export function findNearestIndex(touchX, coords = []) {
  if (!coords || coords.length === 0) return -1
  if (coords.length === 1) return 0

  let best = 0
  let bestDist = Infinity
  for (let i = 0; i < coords.length; i++) {
    const dist = Math.abs(coords[i].x - touchX)
    if (dist < bestDist) {
      bestDist = dist
      best = i
    }
  }
  return best
}

/**
 * 填充区域路径 = 折线路径 + 向下闭合到底部
 */
export function calcAreaPath(coords = [], linePath = '', baseY = 100) {
  if (!coords || coords.length < 2) return ''
  const last = coords[coords.length - 1]
  const first = coords[0]
  return `${linePath} L ${last.x} ${baseY} L ${first.x} ${baseY} Z`
}

/**
 * 数据点标记：最后一个点画大一点、实心高亮
 *
 * @param {Array} coords
 * @param {string} color 主题色
 * @param {string} bgColor 背景色（空心点的填充）
 */
export function calcMarkers(coords = [], color = '#07C160', bgColor = 'var(--app-card)') {
  const last = coords.length - 1
  return coords.map((p, i) => ({
    x: p.x,
    y: p.y,
    r: i === last ? 3.2 : 2,
    fill: i === last ? color : bgColor
  }))
}

/** YYYY-MM-DD -> M/D */
export function formatChartDay(day) {
  if (!day) return ''
  const parts = String(day).split('-')
  if (parts.length < 3) return day
  return `${Number(parts[1])}/${Number(parts[2])}`
}

/**
 * 生成 SVG 源码（整张图，包括折线、填充、数据点）
 *
 * ★ 为什么是「一整张 SVG」而不是多个元素 ★
 *   uni-app 的 template 里不解析 <svg> 标签 ——
 *   它会被当成文本节点忽略，编译期不报错，运行时就是空白。
 *   （uni-app 不做 HTML 解析，只认 view / text / image 等内置组件。）
 *
 *   所以只能把 SVG 拼成字符串，再用 <image> 以
 *   data:image/svg+xml;base64 的形式加载。
 *   App 端（Vue3）跑在 WebView 上，WebView 支持 SVG。
 *
 * @param {object} opts
 * @param {Array} opts.coords 坐标
 * @param {string} opts.linePath 折线路径
 * @param {string} opts.areaPath 填充路径
 * @param {Array} opts.markers 数据点
 * @param {number} opts.activeIndex 当前触摸命中的点下标（-1 表示不显示任何点）
 * @param {string} opts.color 主题色
 * @param {number} opts.zeroY 0 基线的 y（null 表示不画）
 * @param {number} opts.width viewBox 宽
 * @param {number} opts.height viewBox 高
 * @param {string} opts.bgColor 背景色（数据点的空心填充）
 * @param {boolean} opts.onlyActive 只画命中的点和辅助线，不画折线和填充
 *   （叠在底图上用，避免每次触摸都重画整张图导致闪烁）
 * @returns {string} SVG 源码
 */
export function buildSvgSource(opts = {}) {
  const {
    coords = [], linePath = '', areaPath = '', markers = [],
    color = '#07C160', zeroY = null,
    width = 300, height = 100, bgColor = '#FFFFFF',
    activeIndex = -1, onlyActive = false
  } = opts

  if (!linePath) return ''

  const parts = []
  parts.push(
    /*
     * ★ preserveAspectRatio="none" ★
     *   不写这个属性时，SVG 默认是 "xMidYMid meet" ——
     *   **等比缩放并居中**。
     *   viewBox 是 300×100（3:1），而容器实际可能是 686×150（4.57:1），
     *   比例不同，meet 会按较小的缩放比适配：
     *     高度方向铺满（150/100 = 1.5 倍）
     *     宽度方向只用了 300 × 1.5 = 450rpx，
     *     剩下的 236rpx 变成左右各约 118rpx 的空白 ——
     *     折线看着「横向太窄、被挤在中间」。
     *
     *   改成 none = 不保持比例、拉伸铺满整个视口，
     *   曲线宽度就和容器一致了。
     *
     *   会不会把图压扁？折线是数据可视化，
     *   纵向拉伸只影响斜率观感，不影响数据准确性，
     *   而且我们用 padTop/padBottom 已经把上下留白控制住了。
     */
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" ` +
    `width="${width}" height="${height}" preserveAspectRatio="none">`
  )

  // 渐变填充
  if (areaPath) {
    parts.push(
      '<defs>' +
      '<linearGradient id="g" x1="0" y1="0" x2="0" y2="1">' +
      `<stop offset="0%" stop-color="${color}" stop-opacity="0.22"/>` +
      `<stop offset="100%" stop-color="${color}" stop-opacity="0"/>` +
      '</linearGradient></defs>'
    )
    parts.push(`<path d="${areaPath}" fill="url(#g)"/>`)
  }

  // 0 值基线
  if (zeroY !== null && zeroY !== undefined) {
    parts.push(
      `<line x1="0" y1="${zeroY}" x2="${width}" y2="${zeroY}" ` +
      'stroke="#EBEDF0" stroke-width="1" stroke-dasharray="3 3"/>'
    )
  }

  // 折线（onlyActive 时不画，叠在底图上）
  if (!onlyActive) {
    parts.push(
      `<path d="${linePath}" fill="none" stroke="${color}" ` +
      'stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'
    )
  }

  // 数据点：默认不显示，只画当前触摸命中的那个
  if (activeIndex >= 0 && markers[activeIndex]) {
    const m = markers[activeIndex]
    parts.push(
      `<circle cx="${m.x}" cy="${m.y}" r="${m.r}" ` +
      `fill="${color}" stroke="${color}" stroke-width="1.5"/>`
    )
    // 命中点画一条竖线，方便对齐看
    parts.push(
      `<line x1="${m.x}" y1="${m.y}" x2="${m.x}" y2="${height}" ` +
      `stroke="${color}" stroke-width="1" stroke-opacity="0.35"/>`
    )
  }

  parts.push('</svg>')
  return parts.join('')
}

/**
 * SVG 源码 -> data URI（给 <image> 的 src 用）
 *
 * 用 encodeURIComponent 而不是 base64：
 *   - base64 需要 btoa，中文/特殊字符要额外处理，容易出错
 *   - URI 编码更简单，而且 <image> 同样认这个形式
 *   - 注意：# 必须编码，否则会被当成 URL fragment
 */
export function svgToDataUri(svg) {
  if (!svg) return ''
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}
