/**
 * 颜色换算 —— 自定义主题色选择器用
 *
 * 只做纯计算，不碰页面 / DOM，方便 Node 直接测试。
 * 支持 #RGB / #RRGGBB，统一输出大写 #RRGGBB。
 */

/** 把用户输入整理成 #RRGGBB；非法值返回空串 */
export function normalizeHex(value) {
  let s = String(value || '').trim()
  if (!s) return ''
  if (s[0] !== '#') s = '#' + s
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    s = '#' + s.slice(1).split('').map((c) => c + c).join('')
  }
  return /^#[0-9a-f]{6}$/i.test(s) ? s.toUpperCase() : ''
}

/** #RRGGBB -> { r, g, b }（0~255） */
export function hexToRgb(hex) {
  const h = normalizeHex(hex)
  if (!h) return { r: 0, g: 0, b: 0 }
  const n = parseInt(h.slice(1), 16)
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}

function to2(v) {
  return Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')
}

/** { r, g, b } -> #RRGGBB */
export function rgbToHex(r, g, b) {
  return `#${to2(r)}${to2(g)}${to2(b)}`.toUpperCase()
}

/**
 * RGB -> HSV
 * h: 0~360；s / v: 0~1
 */
export function rgbToHsv(r, g, b) {
  const rr = Math.max(0, Math.min(255, Number(r) || 0)) / 255
  const gg = Math.max(0, Math.min(255, Number(g) || 0)) / 255
  const bb = Math.max(0, Math.min(255, Number(b) || 0)) / 255
  const max = Math.max(rr, gg, bb)
  const min = Math.min(rr, gg, bb)
  const d = max - min
  let h = 0
  if (d !== 0) {
    if (max === rr) h = ((gg - bb) / d) % 6
    else if (max === gg) h = (bb - rr) / d + 2
    else h = (rr - gg) / d + 4
    h *= 60
  }
  if (h < 0) h += 360
  return { h, s: max === 0 ? 0 : d / max, v: max }
}

/** HSV -> RGB（h 可以超过 360，内部会归一到 0~360） */
export function hsvToRgb(h, s, v) {
  const hh = ((Number(h) || 0) % 360 + 360) % 360
  const ss = Math.max(0, Math.min(1, Number(s) || 0))
  const vv = Math.max(0, Math.min(1, Number(v) || 0))
  const c = vv * ss
  const x = c * (1 - Math.abs((hh / 60) % 2 - 1))
  const m = vv - c
  let r = 0
  let g = 0
  let b = 0
  if (hh < 60) { r = c; g = x }
  else if (hh < 120) { r = x; g = c }
  else if (hh < 180) { g = c; b = x }
  else if (hh < 240) { g = x; b = c }
  else if (hh < 300) { r = x; b = c }
  else { r = c; b = x }
  return {
    r: (r + m) * 255,
    g: (g + m) * 255,
    b: (b + m) * 255
  }
}

/** #RRGGBB -> HSV */
export function hexToHsv(hex) {
  const { r, g, b } = hexToRgb(hex)
  return rgbToHsv(r, g, b)
}

/** HSV -> #RRGGBB */
export function hsvToHex(h, s, v) {
  const { r, g, b } = hsvToRgb(h, s, v)
  return rgbToHex(r, g, b)
}

/**
 * 色块上应该用深色还是浅色文字。
 * 用感知亮度（G 权重最高），比简单平均更符合肉眼观感。
 */
export function contrastText(hex) {
  const { r, g, b } = hexToRgb(hex)
  const luma = (r * 299 + g * 587 + b * 114) / 1000
  return luma > 160 ? '#323233' : '#FFFFFF'
}
