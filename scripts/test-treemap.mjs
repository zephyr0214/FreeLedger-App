/**
 * 矩形树图（treemap）与图表样式配置的回归测试
 *
 *   node scripts/test-treemap.mjs
 *
 * 覆盖：
 *   1. squarify 布局：矩形都在画布内、互不重叠、面积与金额成比例
 *   2. buildTreemapTiles：瓦片坐标 / 占比 / 文字颜色 / 上限合并「其他」
 *   3. 统计页接入：分类 / 账户面板按配置切换环形图或矩形树图
 *   4. 组件管理页：分类 / 账户面板有「环形图 / 矩形树图」切换
 *   5. 组件宽高自适应：按容器实测宽度计算，高度随宽度变化
 */

import { readFileSync } from 'fs'
import { join, dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import {
  squarify, buildTreemapTiles, treemapTextColor, TREEMAP_MAX_TILES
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

const W = 300
const H = 180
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
  check('面积比 2:1', Math.abs(byId.b / byId.a - 2) < 0.02, true)
  check('面积比 3:2', Math.abs(byId.c / byId.b - 1.5) < 0.02, true)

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

/* ------------------------------------------ 2. 瓦片 */

console.log('=== buildTreemapTiles ===')

{
  check('宽高非法 → 空数组', buildTreemapTiles([{ name: 'a', amount: 1 }], { width: 0, height: 100 }), [])
  check('没有数据 → 空数组', buildTreemapTiles([], { width: W, height: H }), [])
  check('金额全是 0 → 空数组', buildTreemapTiles([{ name: 'a', amount: 0, color: '#ff0000' }], { width: W, height: H }), [])

  const tiles = buildTreemapTiles([
    { name: '餐饮', amount: 6000, color: '#FF6B35' },
    { name: '交通', amount: 3000, color: '#1989FA' },
    { name: '购物', amount: 1000, color: '#FFD60A' }
  ], { width: W, height: H, total: 10000 })

  check('三块瓦片', tiles.length, 3)
  check('都在画布内', tiles.every((t) =>
    t.x >= 0 && t.y >= 0 && t.x + t.w <= W + 0.01 && t.y + t.h <= H + 0.01
  ), true)
  check('占比 60%', tiles[0].pctText, '60%')
  check('占比 30%', tiles[1].pctText, '30%')
  check('占比 10%', tiles[2].pctText, '10%')
  check('金额带回来', tiles[0].amount, 6000)
  check('深底用白字', tiles[0].textColor, '#ffffff')

  const yellow = buildTreemapTiles([{ name: '购物', amount: 100, color: '#FFD60A' }], { width: W, height: H })
  check('浅底用深字', yellow[0].textColor, '#1f2329')
  check('浅色亮度判断', treemapTextColor('#FFD60A'), '#1f2329')
  check('深色亮度判断', treemapTextColor('#1989FA'), '#ffffff')
}

console.log('=== 超过上限合并「其他」===')

{
  const items = Array.from({ length: 20 }, (_, i) => ({
    name: `分类${i + 1}`,
    amount: 1000 - i * 10,
    color: '#1989FA'
  }))
  const tiles = buildTreemapTiles(items, { width: W, height: H, maxTiles: TREEMAP_MAX_TILES })
  const other = tiles.find((t) => t.name === '其他')
  check('最多 10 块', tiles.length, TREEMAP_MAX_TILES)
  check('有「其他」块', !!other, true)
  check('「其他」用中性灰', other && other.color, '#C9CED6')
  check('金额总和不变', tiles.reduce((s, t) => s + t.amount, 0), items.reduce((s, t) => s + t.amount, 0))
}

console.log('=== 小方块不写字 ===')

{
  const tiles = buildTreemapTiles([
    { name: '特别大的分类', amount: 999900, color: '#1989FA' },
    { name: '很小的分类', amount: 100, color: '#FFD60A' }
  ], { width: W, height: H })
  check('大块显示名称', tiles[0].showName, true)
  check('大块显示占比', tiles[0].showPct, true)
  check('小块不显示名称', tiles[tiles.length - 1].showName, false)
  check('小块不显示占比', tiles[tiles.length - 1].showPct, false)
}

/* ------------------------------------------ 3. 统计页接入 */

console.log('=== 统计页：按配置切换图表 ===')

{
  const stats = read('pages/stats/index.vue')
  check('引入 TreemapChart', /import TreemapChart from '@\/components\/TreemapChart\.vue'/.test(stats), true)
  check('不再用 treemapToDataUri', /treemapToDataUri/.test(stats), false)
  check('引入 chartModeOf', /chartModeOf/.test(stats), true)
  check('分类图表模式', /categoryChartMode = computed/.test(stats), true)
  check('账户图表模式', /accountChartMode = computed/.test(stats), true)
  check('分类环形图有 v-if', /v-if="categoryChartMode === 'donut'"/.test(stats), true)
  check('分类矩形树图有 v-else', /v-else class="treemap-wrap"/.test(stats), true)
  check('账户环形图有 v-if', /v-if="accountChartMode === 'donut'"/.test(stats), true)
  check('分类用 TreemapChart', /<TreemapChart :items="categoryStats"/.test(stats), true)
  check('账户用 TreemapChart', /<TreemapChart[\s\S]{0,80}:items="accountViewList"/.test(stats), true)
}

console.log('=== TreemapChart：宽高自适应 ===')

{
  const comp = read('components/TreemapChart.vue')
  check('组件存在', /name: 'TreemapChart'/.test(comp), true)
  check('按容器实测宽度', /boundingClientRect/.test(comp), true)
  check('调用 buildTreemapTiles', /buildTreemapTiles/.test(comp), true)
  check('高度由宽度推算', /boxHeight = computed\(\(\) => Math\.round\(boxWidth\.value \/ \(props\.ratio/.test(comp), true)
  check('绝对定位渲染瓦片', /position: absolute/.test(comp), true)
  check('瓦片用百分比文字', /tm-pct/.test(comp), true)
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
