/**
 * 矩形树图（treemap）与图表样式配置的回归测试
 *
 *   node scripts/test-treemap.mjs
 *
 * 覆盖：
 *   1. squarify 布局：矩形都在画布内、互不重叠、面积与金额成比例
 *   2. buildTreemapSvg：空数据 / 合并「其他」/ XML 转义 / 文字颜色
 *   3. 统计页接入：分类 / 账户面板按配置切换环形图或矩形树图
 *   4. 组件管理页：分类 / 账户面板有「环形图 / 矩形树图」切换
 */

import { readFileSync } from 'fs'
import { join, dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import {
  squarify, buildTreemapSvg, treemapToDataUri, TREEMAP_SIZE, TREEMAP_MAX_TILES
} from '../utils/treemap.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf-8')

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

const W = TREEMAP_SIZE.width
const H = TREEMAP_SIZE.height
const EPS = 1e-6

/* ------------------------------------------ 1. 布局 */

console.log('=== squarify：画布内、不重叠、面积成比例 ===')

{
  const rects = squarify([
    { id: 'a', value: 1 },
    { id: 'b', value: 2 },
    { id: 'c', value: 3 }
  ], W, H)

  check('三块都画出来', rects.length, 3)
  check('都在画布内', rects.every((r) =>
    r.x >= -EPS && r.y >= -EPS &&
    r.x + r.w <= W + EPS && r.y + r.h <= H + EPS
  ), true)

  const area = (r) => r.w * r.h
  const sum = rects.reduce((s, r) => s + area(r), 0)
  check('面积铺满画布', Math.abs(sum - W * H) < 0.5, true)

  // value 1:2:3 → 面积 1:2:3
  const byId = {}
  for (const r of rects) byId[r.id] = area(r)
  const ratio21 = byId.b / byId.a
  const ratio32 = byId.c / byId.b
  check('面积比 2:1', Math.abs(ratio21 - 2) < 0.02, true)
  check('面积比 3:2', Math.abs(ratio32 - 1.5) < 0.02, true)

  // 两两相交面积应为 0
  let overlap = 0
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i]
      const b = rects[j]
      const ow = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
      const oh = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
      if (ow > 0.01 && oh > 0.01) overlap += ow * oh
    }
  }
  check('矩形互不重叠', overlap < 0.01, true)
}

{
  const rects = squarify([{ value: 5 }, { value: 0 }, { value: -3 }], W, H)
  check('零 / 负值被丢弃', rects.length, 1)
  check('只有一个时铺满', rects[0].w * rects[0].h, W * H)

  check('空数据返回空数组', squarify([], W, H), [])
}

/* ------------------------------------------ 2. SVG */

console.log('=== buildTreemapSvg ===')

{
  check('没有数据 → 空串', buildTreemapSvg([]), '')
  check('金额全是 0 → 空串', buildTreemapSvg([{ name: 'a', amount: 0, color: '#ff0000' }]), '')

  const svg = buildTreemapSvg([
    { name: '餐饮', amount: 6000, color: '#FF6B35' },
    { name: '交通', amount: 3000, color: '#1989FA' },
    { name: '购物', amount: 1000, color: '#FFD60A' }
  ])
  check('有 svg 根节点', /^<svg [^>]*viewBox="0 0 300 180"/.test(svg), true)
  check('三块 rect', (svg.match(/<rect /g) || []).length, 3)
  check('显示名称', /餐饮/.test(svg), true)
  check('显示占比', /60%/.test(svg), true)
  check('黄底用深色字', /fill="#1f2329"/.test(svg), true)
  check('深底用白字', /fill="#ffffff"/.test(svg), true)
}

console.log('=== 超过上限合并「其他」===')

{
  const items = Array.from({ length: 20 }, (_, i) => ({
    name: `分类${i + 1}`,
    amount: 1000 - i * 10,
    color: '#1989FA'
  }))
  const svg = buildTreemapSvg(items, { maxTiles: TREEMAP_MAX_TILES })
  check('最多画 10 块', (svg.match(/<rect /g) || []).length, TREEMAP_MAX_TILES)
  check('出现「其他」', /其他/.test(svg), true)
  check('「其他」用中性灰', /fill="#C9CED6"/.test(svg), true)
}

console.log('=== XML 转义 ===')

{
  const svg = buildTreemapSvg([{ name: '<a&b>', amount: 100, color: '#1989FA' }])
  check('名称被转义', /&lt;a&amp;b&gt;/.test(svg), true)
  check('不出现裸标签', /<a&b>/.test(svg), false)
}

console.log('=== data URI ===')

{
  const uri = treemapToDataUri([{ name: '餐饮', amount: 100, color: '#FF6B35' }])
  check('是 svg data URI', uri.startsWith('data:image/svg+xml;charset=utf-8,'), true)
  check('空数据 → 空串', treemapToDataUri([]), '')
}

/* ------------------------------------------ 3. 统计页接入 */

console.log('=== 统计页：按配置切换图表 ===')

{
  const stats = read('pages/stats/index.vue')
  check('引入 treemapToDataUri', /import \{ treemapToDataUri \} from '@\/utils\/treemap\.js'/.test(stats), true)
  check('引入 chartModeOf', /chartModeOf/.test(stats), true)
  check('分类图表模式', /categoryChartMode = computed/.test(stats), true)
  check('账户图表模式', /accountChartMode = computed/.test(stats), true)
  check('分类环形图有 v-if', /v-if="categoryChartMode === 'donut'"/.test(stats), true)
  check('分类矩形树图有 v-else', /v-else class="treemap-wrap"/.test(stats), true)
  check('账户环形图有 v-if', /v-if="accountChartMode === 'donut'"/.test(stats), true)
  check('分类树图 URI', /categoryTreemapUri/.test(stats), true)
  check('账户树图 URI', /accountViewTreemapUri/.test(stats), true)
  check('树图撑满卡片宽度', /\.treemap-img \{[^}]*width: 100%/.test(stats), true)
}

/* ------------------------------------------ 4. 组件管理页 */

console.log('=== 组件管理：图表样式配置项 ===')

{
  const page = read('pages/settings/stats-panels.vue')
  check('引入 setPanelChart', /setPanelChart/.test(page), true)
  check('引入 chartModeOf', /chartModeOf/.test(page), true)
  check('有图表样式配置行', /config-label">图表样式/.test(page), true)
  check('环形图按钮', /环形图</.test(page), true)
  check('矩形树图按钮', /矩形树图</.test(page), true)
  check('只在 chart 面板显示', /v-if="p\.chart"/.test(page), true)
  check('食品分类只给恩格尔', /v-if="p\.key === 'engel'" class="config-row"/.test(page), true)
  check('切换即保存', /onSetChart\(p\.key, 'treemap'\)/.test(page), true)
}

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`)
if (fail > 0) process.exit(1)
