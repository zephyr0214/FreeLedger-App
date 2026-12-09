/**
 * 主题相关的纯函数测试
 *
 *   node scripts/test-theme.mjs
 *
 * 覆盖：
 *   1. buildCssVars 注入的组件库主色变量
 *   2. 深色模式下的 --wot-dark-* 变量
 *   3. wotThemeClass 返回的 class
 *   4. refreshTabBarTheme 的「冲缓存」逻辑
 */

import { readFileSync } from 'fs'
import { join } from 'path'
import {
  buildCssVars, buildWotCssVars, wotThemeClass, THEME_PRESETS,
  CUSTOM_THEME_KEY, getPreset,
  isSystemDark, resolveDark, watchSystemTheme, THEME_MODE, applyNativeTheme,
  TABBAR_FONT_COLOR_LIGHT, TABBAR_FONT_COLOR_DARK
} from '../utils/theme.js'
import {
  normalizeHex, hexToRgb, rgbToHex, rgbToHsv, hsvToRgb,
  hexToHsv, hsvToHex, contrastText
} from '../utils/color.js'
import { COLOR_PALETTE, DEFAULT_COLOR } from '../utils/colorPalette.js'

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

/** 把 "k:v;k2:v2" 解析成对象 */
function parseVars(css) {
  const out = {}
  for (const part of String(css).split(';')) {
    const i = part.indexOf(':')
    if (i === -1) continue
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim()
  }
  return out
}

console.log('=== 浅色模式的变量 ===')

const lightVars = parseVars(buildCssVars('blue', false))

check('主色变量存在', typeof lightVars['--wot-color-theme'], 'string')
check('主色是蓝色', lightVars['--wot-color-theme'], '#1989FA')
check('primary 变量是蓝色', lightVars['--wot-color-primary'], '#1989FA')
check('按钮主色变量', lightVars['--wot-button-primary-bg-color'], '#1989FA')
check('开关主色变量', lightVars['--wot-switch-checked-bg-color'], '#1989FA')
check('单选主色变量', lightVars['--wot-radio-checked-color'], '#1989FA')
check('app 主色', lightVars['--app-primary'], '#1989FA')
check('app 底色是浅色', lightVars['--app-bg'], '#F7F8FA')
check('浅色不含深色背景变量', lightVars['--wot-dark-background'], undefined)

console.log('=== 深色模式的变量 ===')

const darkVars = parseVars(buildCssVars('green', true))

check('深色背景变量存在', typeof darkVars['--wot-dark-background'], 'string')
check('深色颜色变量存在', typeof darkVars['--wot-dark-color'], 'string')
check('app 底色是黑色', darkVars['--app-bg'], '#000000')
check('app 卡片是深灰', darkVars['--app-card'], '#1C1C1E')
check('深色下主色仍是绿色', darkVars['--wot-color-theme'], '#07C160')

console.log('=== 主题色预设 ===')

for (const p of THEME_PRESETS) {
  const v = parseVars(buildCssVars(p.key, false))
  check(`${p.key} 主色`, v['--wot-color-theme'], p.primary)
  check(`${p.key} app 主色`, v['--app-primary'], p.primary)
}

console.log('=== 深色 class ===')

check('深色 class', wotThemeClass(true), 'wot-theme-dark')
check('浅色 class', wotThemeClass(false), 'wot-theme-light')

console.log('=== tabBar 配色（自绘底栏）===')

/* ---------------- 原生 tabBar 刷新逻辑已整体删除 ----------------
 * 底栏改成自绘悬浮组件后，applyTabBarTheme / refreshTabBarTheme /
 * TABBAR_ITEMS 全都没有调用方了，已经删掉。
 * 这里改为断言「它们确实不在了」，防止有人凭记忆又加回来
 * （加回来会调 uni.showTabBar / setTabBarStyle，
 *   把已隐藏的原生栏重新显示，和自绘栏叠成两条）。
 */
{
  const themeSrc = readFileSync(join(process.cwd(), 'utils/theme.js'), 'utf-8')
  check('applyTabBarTheme 已删除', /function applyTabBarTheme/.test(themeSrc), false)
  check('refreshTabBarTheme 已删除', /function refreshTabBarTheme/.test(themeSrc), false)
  check('TABBAR_ITEMS 已删除', /const TABBAR_ITEMS/.test(themeSrc), false)
  // 只查「真实调用」，注释里提到这些 API 名字是允许的
  check('不再调 setTabBarStyle', /uni\.setTabBarStyle\(/.test(themeSrc), false)
  check('不再调 setTabBarItem', /uni\.setTabBarItem\(/.test(themeSrc), false)
}

/* --------------- tabBar 文字色常量仍然保留 ---------------
 * 自绘底栏直接用这两个值当未选中态文字色
 * （见 components/AppTabBar.vue 的 fontColor）。
 */
check('浅色下 tabBar 文字色加深', TABBAR_FONT_COLOR_LIGHT, '#646566')
check('深色下 tabBar 文字色', TABBAR_FONT_COLOR_DARK, '#A1A1A6')

/* --------------- 选中态醒目（文字加回但缩小） --------------- */
{
  const tabbarCode = readFileSync(join(process.cwd(), 'components/AppTabBar.vue'), 'utf-8')
  check('选中图标完全不透明',
    /\.tab-item\.active \.tab-icon \{[^}]*opacity:\s*1/.test(tabbarCode), true)
  check('选中图标恢复原始大小',
    /\.tab-item\.active \.tab-icon \{[^}]*transform:\s*scale\(1\)/.test(tabbarCode), true)
  check('选中文字用主题色',
    /\.tab-item\.active \.tab-text \{[^}]*color:\s*var\(--app-primary\)/.test(tabbarCode), true)
  check('底栏文字字号 18rpx',
    /\.tab-text\s*\{[^}]*font-size:\s*18rpx/.test(tabbarCode), true)
}

/* ---------------- tabBar 字号 / 图标尺寸 ----------------
 * ★ 这一节在改成「自绘圆角悬浮底栏」后语义变了 ★
 *   原生 tabBar 已经被 uni.hideTabBar 藏起来，视觉全部由
 *   components/AppTabBar.vue 负责（图标 44rpx ≈ 22px）。
 *   pages.json 里这些值仍然保留，但**不再影响显示** ——
 *   它们只是给「万一自绘栏加载失败、原生栏露出来」留的兜底值。
 *   所以这里不再死锁具体数值，只校验它们存在且格式合理，
 *   免得用户每次微调视觉都要改测试。
 */
{
  const pagesJson = JSON.parse(
    readFileSync(join(process.cwd(), 'pages.json'), 'utf-8')
      .replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
  )
  const tb = pagesJson.tabBar || {}
  check('tabBar 有 fontSize', /^\d+px$/.test(String(tb.fontSize)), true)
  check('tabBar 有 iconWidth', /^\d+px$/.test(String(tb.iconWidth)), true)

  // 真正的视觉尺寸在自绘组件里，这条必须盯着
  const tabbarCode = readFileSync(join(process.cwd(), 'components/AppTabBar.vue'), 'utf-8')
  check('自绘底栏图标 42rpx', /\.tab-icon\s*\{[^}]*width:\s*42rpx/.test(tabbarCode), true)
  check('自绘底栏高度 96rpx', /\.tabbar\s*\{[^}]*height:\s*96rpx/.test(tabbarCode), true)
  check('+ 按钮与底栏同高', /\.tab-add\s*\{[^}]*height:\s*96rpx/.test(tabbarCode), true)

  /* ★ 圆角统一：pill 与 + 圆按钮必须是同一曲率 ★
   *   + 按钮是正圆（border-radius:50%，半径 = 高度的一半 = 48rpx）。
   *   pill 若用 36rpx 这种固定值，两端就比圆按钮「方」，看着不统一；
   *   必须用 999rpx 封顶，让半径自动等于高度的一半。
   */
  check('pill 圆角是全圆角', /\.tabbar\s*\{[^}]*border-radius:\s*999rpx/.test(tabbarCode), true)
  check('+ 按钮是正圆', /\.tab-add\s*\{[^}]*border-radius:\s*50%/.test(tabbarCode), true)

  /* ★ 玻璃质感 + 降级 ★
   *   用户要「苹果那种带点玻璃感」。
   *   backdrop-filter 在 App 端（尤其安卓 WebView）支持很差，
   *   所以必须「支持才模糊、不支持给高不透明底」，
   *   否则会出现「透出内容但没糊」的脏效果。
   */
  check('用了 backdrop-filter', /backdrop-filter:\s*saturate/.test(tabbarCode), true)
  check('毛玻璃包在 @supports 里', /@supports[^{]*backdrop-filter[\s\S]*?\.tabbar\s*\{/.test(tabbarCode), true)
  /*
   * ★ 变量名统一为 --glass-* ★
   *   tabbar 和 + 弹出的对话框共用同一套柔光玻璃（utils/theme.js 的 glassVars），
   *   所以变量从 --bar-* 改名成了 --glass-*。断言跟着改名，
   *   校验的仍然是「必须有降级底色 + 默认走降级 + 支持时才模糊」这套机制。
   */
  check('有降级底色变量', /--glass-bg-solid/.test(tabbarCode), true)
  check('默认走降级底色', /\.tabbar\s*\{[^}]*background-color:\s*var\(--glass-bg-solid/.test(tabbarCode), true)
  check('玻璃变量走公共工具', /glassVars/.test(tabbarCode), true)
  check('有玻璃内高光', /inset 0 1rpx 0/.test(tabbarCode), true)

  /* ★ 横向不撑满 ★
   *   pill 若用 flex:1 会被拉成通到底的横条，失去悬浮感。
   *   必须给固定宽度 + 外层居中。
   */
  check('pill 不再 flex:1 拉满', /\.tabbar\s*\{[^}]*flex:\s*1/.test(tabbarCode), false)
  check('pill 有固定宽度', /\.tabbar\s*\{[^}]*width:\s*\d+rpx/.test(tabbarCode), true)
  check('外层内容居中', /\.tabbar-host\s*\{[^}]*justify-content:\s*center/.test(tabbarCode), true)

  /* ★ 底栏与 + 按钮必须分离 ★ */
  check('两块之间有 gap', /\.tabbar-row\s*\{[^}]*gap:\s*\d+rpx/.test(tabbarCode), true)

  /* ★ 选中滑块：全圆角 + 浅主题色 + 平滑过渡 ★
   *   用户要求「图标下方加一个全圆角的浅主题色滑块，切换过渡自然」。
   *   三条缺一不可：
   *     · 圆角 999rpx（全圆角，和底栏曲率一致）
   *     · 背景取 store 的 primaryLight（浅主题色）
   *     · 用 transform 位移 + transition（能滑过去，不是跳过去）
   */
  check('有选中滑块', /class="tab-slider"/.test(tabbarCode), true)
  // 用户最终确认：全圆角胶囊（999rpx），不要圆角矩形
  check('滑块是全圆角', /\.tab-slider\s*\{[^}]*border-radius:\s*999rpx/.test(tabbarCode), true)
  check('滑块直接上色', /\.tab-slider\s*\{[^}]*background-color:\s*var\(--slider-color/.test(tabbarCode), true)
  // 定位用 left（transform 留给入场动画，两者会互相覆盖）
  check('滑块用 left 定位', /left:\s*`calc\(/.test(tabbarCode), true)
  check('滑块用 transform 位移', /transform:\s*`translateX\(/.test(tabbarCode), false)
  check('滑块用浅主题色', /primaryLight/.test(tabbarCode), true)
  check('store 有 primaryLight', /primaryLight\(state\)\s*\{/.test(
    readFileSync(join(process.cwd(), 'stores/setting.js'), 'utf-8')), true)

  /* ★ 滑块必须铺满整格，不能缩水 ★
   *   上一版套了 ::after 再内缩，实际比格子小一圈。
   *   现在 96rpx 的胶囊里，滑块 84rpx（上下各留 6rpx 呼吸）。
   */
  const sliderH = (tabbarCode.match(/\.tab-slider\s*\{[^}]*height:\s*(\d+)rpx/) || [])[1]
  check('滑块高度 >= 80rpx（铺满整格）', Number(sliderH) >= 80, true)
  check('滑块不再套 ::after 内缩', /\.tab-slider::after/.test(tabbarCode), false)

  /* ★ 滑块：硬切，不要任何动效 ★
   *   4 个 tab 是不同 webview，切页时组件重新挂载，
   *   跨页位移不可观察（前几版验证过）。用户明确要求「硬切即可」。
   *   所以这些都得是空的：transition、animation、keyframes。
   */
  const sliderBlock = (tabbarCode.match(/\.tab-slider\s*\{[^}]*\}/) || [''])[0]
  check('滑块 transition 是 none', /transition:\s*none/.test(sliderBlock), true)
  check('滑块 animation 是 none', /animation:\s*none/.test(sliderBlock), true)
  check('滑块没有真实过渡时长', /transition:[^;]*\ds/.test(sliderBlock), false)
  check('滑块没有真实动画名', /animation:\s*(?!none)\w/.test(sliderBlock), false)
  check('没有 slider-pop 关键帧', /@keyframes slider-pop/.test(tabbarCode), false)
  check('图标没有 transition', /\.tab-icon\s*\{[^}]*transition:/.test(tabbarCode), false)
  check('底栏文字 18rpx 且存在', /class="tab-text"/.test(tabbarCode) && /\.tab-text\s*\{[^}]*font-size:\s*18rpx/.test(tabbarCode), true)
  // 跨页位置记忆也一并删除（注释里说明历史是允许的，但不能有 state/action）
  const uiSrc = readFileSync(join(process.cwd(), 'stores/ui.js'), 'utf-8')
  check('store 没有 lastTabIndex 状态', /lastTabIndex:\s*-?\d/.test(uiSrc), false)
  check('store 没有 setLastTabIndex', /setLastTabIndex\s*\(/.test(uiSrc), false)

  /* ★ 弹层打开时底栏要一起收起 ★
   *   记账面板 / 速记输入条是全屏弹层，底栏留在遮罩边缘会露一角。
   */
  check('底栏有 hidden 开关', /hidden:\s*\{\s*type:\s*Boolean/.test(tabbarCode), true)
  const homeSrc = readFileSync(join(process.cwd(), 'pages/index/index.vue'), 'utf-8')
  check('首页把 hidden 接到弹层与多选', /:hidden="showQuickAdd \|\| showPanel \|\| selectMode"/.test(homeSrc), true)

  /* ★ 旧的原生 tabBar 代码必须删干净 ★
   *   残留的 showTabBar() 会把隐藏的原生栏重新显示，
   *   和自绘底栏叠成两条 —— 这类残留极难排查，所以要锁住。
   */
  const cycleSrc = readFileSync(join(process.cwd(), 'components/CyclePanel.vue'), 'utf-8')
  check('CyclePanel 不再调 showTabBar', /uni\.showTabBar\(/.test(cycleSrc), false)
  check('CyclePanel 不再调 hideTabBar', /uni\.hideTabBar\(/.test(cycleSrc), false)
  const txnPanelSrc = readFileSync(join(process.cwd(), 'components/TxnPanel.vue'), 'utf-8')
  check('TxnPanel 不再调 showTabBar', /uni\.showTabBar\(/.test(txnPanelSrc), false)
  const quickAddSrc = readFileSync(join(process.cwd(), 'components/QuickAddBar.vue'), 'utf-8')
  check('QuickAddBar 不再调 showTabBar', /uni\.showTabBar\(/.test(quickAddSrc), false)
  // 全项目只允许 utils/tabBar.js 调 hideTabBar（唯一入口）
  check('hideTabBar 只出现在 utils/tabBar.js',
    /uni\.hideTabBar\(/.test(readFileSync(join(process.cwd(), 'utils/tabBar.js'), 'utf-8')), true)

  /* ★ 设置页顶部的说明块已按用户要求删除 ★
   *   用户：「删除标签管理和类似标签管理的所有页面的这种上面的这段提示语组件」
   *   涉及：标签管理 / 周期管理 / AI 大模型 / 记账按钮设置。
   *   这类「顶部一大段解释性文字」不要了，所以断言它们确实不存在，
   *   防止哪天又有人顺手加回来。
   */
  const HINT_PAGES = [
    'pages/settings/tag.vue',
    'pages/settings/cycle.vue',
    'pages/settings/ai.vue',
    'pages/settings/quick-add.vue'
  ]
  for (const rel of HINT_PAGES) {
    const code = readFileSync(join(process.cwd(), rel), 'utf-8')
    check(`${rel} 没有顶部提示块`, /class="hint-card"/.test(code), false)
  }

  /* ★ 关于页的说明段落要真的分行 ★
   *   bug：段落写在模板里，uni-app 的 <text> 编译期会把换行/缩进
   *   压成空格，white-space: pre-wrap 也救不了（换行符已不存在），
   *   结果整段挤成一坨。
   *   修法：文案放数组，v-for 渲染成多个 <text>，
   *   段落边界由 DOM 结构决定，与模板排版无关。
   */
  const aboutSrc = readFileSync(join(process.cwd(), 'pages/settings/about.vue'), 'utf-8')
  check('关于页用数组渲染段落', /v-for="\(p, i\) in privacyParas"/.test(aboutSrc), true)
  check('关于页有隐私段落数组', /const privacyParas = \[/.test(aboutSrc), true)
  check('关于页有安全段落数组', /const safetyParas = \[/.test(aboutSrc), true)
  check('关于页有功能段落数组', /const featureParas = \[/.test(aboutSrc), true)
  // 只查真实声明（注释里提及历史做法是允许的）
  check('不再依赖 pre-wrap', /white-space:\s*pre-wrap\s*;/.test(aboutSrc), false)

  /* ★ 有序列表 + 前两个字加粗 ★
   *   用户要求：
   *     1. 三段文字里的无序列表（· 开头）改成有序列表（1. 2. 3.）
   *     2. 「主要功能」每条的前两个字加粗
   *
   *   实现要点：
   *     · 序号用 CSS counter 生成，不在文案里手写编号
   *       （否则增删条目要手动重排序号）
   *     · 加粗范围由数据里的 lead 字段决定，不靠正则切前两个字
   */
  check('用 CSS counter 做有序列表', /counter-increment:\s*item/.test(aboutSrc), true)
  check('序号由 content 生成', /content:\s*counter\(item\)/.test(aboutSrc), true)
  check('每个卡片重置计数', /\.prose-card\s*\{[^}]*counter-reset:\s*item/.test(aboutSrc), true)
  check('有列表项样式', /\.prose-item\s*\{/.test(aboutSrc), true)
  check('有加粗前缀样式', /\.list-lead\s*\{[^}]*font-weight:\s*600/.test(aboutSrc), true)
  // lead 必须带冒号：原文是「记账：手动记账面板…」，
  // 冒号若留在 text 里会变成不加粗的普通字，看着像漏了冒号
  check('功能条 lead 带冒号', /\{ type: 'item', lead: '记账：'/.test(aboutSrc), true)
  check('所有功能条 lead 都以：结尾',
    (aboutSrc.match(/lead: '[^']*'/g) || []).every((s) => s.endsWith('：\'')), true)
  check('隐私条不带 lead', /type: 'item', text: '所有账户/.test(aboutSrc), true)
  // 文案里不应再残留「· 」前缀（会和 1. 2. 3. 重复）
  check('文案不再带·前缀', /'· /.test(aboutSrc), false)

  /* ★ 高度与图标 + 小字匹配 ★
   *   96rpx 胶囊里放 42rpx 图标 + 18rpx 文字，上下仍有余量。
   *   锁一个下限，防止后续被改得比图标还矮。
   */
  const pillH = (tabbarCode.match(/\.tabbar\s*\{[^}]*height:\s*(\d+)rpx/) || [])[1]
  check('胶囊高度 >= 90rpx', Number(pillH) >= 90, true)

  /* ★ 4 个 tab 页必须给悬浮底栏留出底部空间 ★
   *   原生 tabBar 会占掉布局高度，内容自然不被挡；
   *   换成悬浮栏后它浮在内容之上，必须靠 padding/占位补回来，
   *   否则最后一条记录会被底栏压住。
   *   这里断言用的是 .tabbar-space（比 .bottom-space 高），
   *   挡住「哪天有人把它换回 bottom-space」的回归。
   */
  const TAB_PAGES = [
    'pages/index/index.vue',
    'pages/account/index.vue',
    'pages/stats/index.vue',
    'pages/mine/index.vue'
  ]
  for (const rel of TAB_PAGES) {
    const code = readFileSync(join(process.cwd(), rel), 'utf-8')
    check(`${rel} 有 tabbar-space 留白`, /class="tabbar-space"/.test(code), true)
  }
}

/* ------------- 冷启动时原生 tabBar 要自己补藏，不能等用户点 tab -------------
 *
 * 改造后的 bug 形态变了：
 *   以前是「颜色/图标停在默认值」，现在是「原生 tabBar 没藏掉，
 *   和自绘圆角底栏叠在一起，出现两条底栏」。
 * 根因相同：首个 tab 页的首次 onShow 常常赶在原生 tabBar 创建之前，
 *      那一轮 hideTabBar 静默失效，之后没有第二次机会。
 * 期望：refreshTabBar() 之后，即使第一轮失效，
 *      stores/setting.js 也会在启动窗口内自己补藏几次。
 *
 * ★ 这里只做源码层面的结构断言 ★
 *   store 依赖 pinia + setTimeout，在 node 里跑真实 store 成本高、
 *   收益低；而这条逻辑的关键就是「有没有补藏」这件事本身，
 *   用源码断言足够挡住「有人把补藏删了」的回归。
 */
{
  const storeSrc = readFileSync(join(process.cwd(), 'stores/setting.js'), 'utf-8')

  check('refreshTabBar 里排了补藏', /refreshTabBar\(\)\s*\{[\s\S]*?_scheduleTabBarRetry\(/.test(storeSrc), true)
  check('有补藏实现 _scheduleTabBarRetry', /_scheduleTabBarRetry\(\)\s*\{/.test(storeSrc), true)
  check('补藏用 setTimeout 延迟重试', /_scheduleTabBarRetry[\s\S]*?setTimeout\(/.test(storeSrc), true)
  check('补藏有启动窗口限制', /TABBAR_BOOT_WINDOW_MS/.test(storeSrc), true)
  check('补藏有防重入标记', /_tabBarRetrying/.test(storeSrc), true)
  // load() 读完设置要重置补藏窗口：启动窗口必须从「设置就绪」起算
  check('load() 重置补藏窗口', /async load\(\)\s*\{[\s\S]*?_tabBarBootAt = Date\.now\(\)/.test(storeSrc), true)
  // 实际动作必须是「隐藏原生栏」，不能再是刷配色
  check('动作是隐藏原生 tabBar', /hideNativeTabBar\(\)/.test(storeSrc), true)

  // 自绘底栏的宿主必须压得住页面内容
  const tabbarCode = readFileSync(join(process.cwd(), 'components/AppTabBar.vue'), 'utf-8')
  check('自绘底栏是 fixed 定位', /\.tabbar-host\s*\{[^}]*position:\s*fixed/.test(tabbarCode), true)
  check('自绘底栏有安全区适配', /env\(safe-area-inset-bottom\)/.test(tabbarCode), true)
}

console.log('=== 系统深浅色检测 ===')

/**
 * 装一个假的 uni.getSystemInfoSync
 * @param {object} info 返回的系统信息
 */
function fakeSystemInfo(info) {
  globalThis.uni = {
    getSystemInfoSync: () => info,
    onThemeChange: () => {},
    offThemeChange: () => {}
  }
}

// osTheme 是正确的字段 —— 优先用它
fakeSystemInfo({ osTheme: 'dark', theme: 'light' })
check('osTheme=dark 识别为深色', isSystemDark(), true)

// ★ 旧字段 theme 在 Android 上总是 light，即使系统是深色 ★
// 这正是原来「不跟随系统」的原因
fakeSystemInfo({ theme: 'light' })
check('只有 theme=light -> 浅色', isSystemDark(), false)

// osTheme 优先于 theme
fakeSystemInfo({ osTheme: 'light', theme: 'dark' })
check('osTheme 优先于 theme', isSystemDark(), false)

// hostTheme（小程序 / UniMPSDK）
fakeSystemInfo({ hostTheme: 'dark' })
check('hostTheme=dark 识别为深色', isSystemDark(), true)

// 什么都没有 -> 浅色
fakeSystemInfo({})
check('没有主题字段 -> 浅色', isSystemDark(), false)

// 抛异常 -> 浅色，不崩
globalThis.uni = { getSystemInfoSync: () => { throw new Error('boom') } }
check('读取异常 -> 浅色', isSystemDark(), false)

console.log('=== resolveDark ===')

fakeSystemInfo({ osTheme: 'dark' })
check('system 模式跟随系统', resolveDark(THEME_MODE.SYSTEM), true)
check('light 模式强制浅色', resolveDark(THEME_MODE.LIGHT), false)
check('dark 模式强制深色', resolveDark(THEME_MODE.DARK), true)

fakeSystemInfo({ osTheme: 'light' })
check('system 模式（系统浅色）', resolveDark(THEME_MODE.SYSTEM), false)
check('light 模式（系统深色时也浅色）', resolveDark(THEME_MODE.LIGHT), false)
check('dark 模式（系统浅色时也深色）', resolveDark(THEME_MODE.DARK), true)

console.log('=== 系统主题监听 ===')

{
  let fired = 0
  const off = watchSystemTheme(() => { fired++ })
  // watchSystemTheme 应该正常返回取消函数
  check('返回取消函数', typeof off, 'function')
  off()
  delete globalThis.uni
}

console.log('=== 原生层主题跟随 ===')

/**
 * ★ 这是「跟随系统 → 深色 → 浅色，切回浅色没生效」那个 bug 的回归测试 ★
 *
 * 根因
 *   原生层（状态栏 / 原生 tabBar / 窗口背景）只在启动时设过一次
 *   setUIStyle('auto')，之后就再也不管了。
 *   于是用户手动选「深色」时，App 内容变深了但原生层还跟着系统；
 *   再切回「浅色」，App 内容变浅了、原生层还是原来的深色 ——
 *   两边不一致，看上去就像「浅色没生效」。
 *
 * 修法
 *   applyNativeTheme(dark, mode) 按模式把原生层设成
 *   system→'auto' / light→'light' / dark→'dark'。
 */
{
  const calls = []
  globalThis.uni = {
    getSystemInfoSync: () => ({ osTheme: 'dark' }),
    setStatusBarStyle: (opt) => calls.push({ type: 'statusbar', opt })
  }
  globalThis.plus = {
    nativeUI: {
      setUIStyle: (style) => calls.push({ type: 'uistyle', style })
    },
    navigator: {
      setStatusBarStyle: (style) => calls.push({ type: 'statusbar', style })
    }
  }

  const uis = () => calls.filter((c) => c.type === 'uistyle').map((c) => c.style)

  // 跟随系统 → 原生层 auto
  applyNativeTheme(true, THEME_MODE.SYSTEM)
  check('跟随系统 -> 原生 auto', uis().includes('auto'), true)

  // 手动深色 → 原生层必须变成 dark（不能还停在 auto）
  calls.length = 0
  applyNativeTheme(true, THEME_MODE.DARK)
  check('手动深色 -> 原生 dark', uis().includes('dark'), true)

  // ★ 手动浅色 → 原生层必须变成 light ★
  //   这正是「切回浅色没生效」那一步
  calls.length = 0
  applyNativeTheme(false, THEME_MODE.LIGHT)
  check('手动浅色 -> 原生 light', uis().includes('light'), true)

  // 状态栏文字色也要跟着：深色背景用浅色文字
  calls.length = 0
  applyNativeTheme(true, THEME_MODE.DARK)
  const sb = calls.find((c) => c.type === 'statusbar')
  check('深色时状态栏用浅色文字', sb ? sb.opt.style : null, 'light')

  calls.length = 0
  applyNativeTheme(false, THEME_MODE.LIGHT)
  const sb2 = calls.find((c) => c.type === 'statusbar')
  check('浅色时状态栏用深色文字', sb2 ? sb2.opt.style : null, 'dark')

  // 重复设置同一种样式不应该重复调（避免原生层反复重绘）
  calls.length = 0
  applyNativeTheme(false, THEME_MODE.LIGHT)
  check('重复设置不重复调原生 API', calls.filter((c) => c.type === 'uistyle').length, 0)

  delete globalThis.uni
  delete globalThis.plus
}

console.log('=== 自定义主题色 ===')

{
  check('短 hex 归一化成六位', normalizeHex('#abc'), '#AABBCC')
  check('不带 # 也能归一化', normalizeHex('1989fa'), '#1989FA')
  check('非法色返回空串', normalizeHex('nope'), '')
  check('hex -> rgb', hexToRgb('#1989FA'), { r: 25, g: 137, b: 250 })
  check('rgb -> hex', rgbToHex(25, 137, 250), '#1989FA')

  const hsv = hexToHsv('#1989FA')
  check('HSV 色相范围', hsv.h >= 0 && hsv.h <= 360, true)
  check('HSV 饱和度范围', hsv.s >= 0 && hsv.s <= 1, true)
  check('HSV 明度范围', hsv.v >= 0 && hsv.v <= 1, true)
  check('HSV -> RGB 红色', hsvToHex(0, 1, 1), '#FF0000')
  check('HSV -> RGB 绿色', hsvToHex(120, 1, 1), '#00FF00')
  check('HSV -> RGB 蓝色', hsvToHex(240, 1, 1), '#0000FF')
  check('HSV/RGB 往返一致', hsvToHex(hsv.h, hsv.s, hsv.v), '#1989FA')
  check('深色背景用白字', contrastText('#1989FA'), '#FFFFFF')
  check('浅色背景用深色字', contrastText('#FFF3E6'), '#323233')

  const custom = getPreset(CUSTOM_THEME_KEY, '#AABBCC')
  check('自定义预设 name', custom.name, '自定义')
  check('自定义预设主色', custom.primary, '#AABBCC')
  check('自定义预设有浅色底', /^#[0-9a-f]{6}$/i.test(custom.light), true)
  check('自定义浅色底不等于主色', custom.light === custom.primary, false)

  const customLight = parseVars(buildCssVars(CUSTOM_THEME_KEY, false, '#AABBCC'))
  check('自定义主题 app 主色', customLight['--app-primary'], '#AABBCC')
  check('自定义主题 wot 主色', customLight['--wot-color-theme'], '#AABBCC')
  const customDark = parseVars(buildCssVars(CUSTOM_THEME_KEY, true, '#AABBCC'))
  check('自定义主题深色主色仍生效', customDark['--app-primary'], '#AABBCC')
  check('自定义主题深色高亮底带色相', /^rgba\(170,187,204,0\.22\)$/.test(customDark['--app-primary-light']), true)

  // 页面 / 底栏接入
  const themePage = readFileSync(join(process.cwd(), 'pages/settings/theme.vue'), 'utf-8')
  check('主题页有自定义颜色入口', /class="custom-color-row"/.test(themePage), true)
  check('主题页接入了颜色选择器', /<ColorPickerSheet/.test(themePage), true)
  check('主题页点入口打开选择器', /openCustomPicker/.test(themePage), true)
  check('自定义色值作为主标题', /isCustomTheme \? customColor : '自定义颜色'/.test(themePage), true)
  check('自定义色值旁有正在使用标签', /class="using-tag">正在使用/.test(themePage), true)
  check('深浅模式行有统一阴影', /\.select-row\s*\{[\s\S]{0,400}?box-shadow/.test(themePage), true)
  check('自定义颜色行有统一阴影', /\.custom-color-row\s*\{[\s\S]{0,400}?box-shadow/.test(themePage), true)
  check('主题色五列布局', /calc\(\(100% - 96rpx\) \/ 5\)/.test(themePage), true)
  check(
    '主题自定义颜色行不再加描边',
    /\.custom-color-row\s*\{[^}]*\bborder:/.test(themePage),
    false
  )

  check('主题预设共 10 套', THEME_PRESETS.length, 10)
  check(
    '主题预设颜色不重复',
    new Set(THEME_PRESETS.map((p) => p.primary.toUpperCase())).size,
    10
  )
  check(
    '主题色按色相排列',
    THEME_PRESETS.map((p) => p.key),
    ['red', 'orange', 'gold', 'green', 'teal', 'blue', 'indigo', 'purple', 'pink', 'grey']
  )
  check('新增琥珀金', THEME_PRESETS.some((p) => p.key === 'gold'), true)
  check('新增靛青', THEME_PRESETS.some((p) => p.key === 'indigo'), true)

  const tabbar = readFileSync(join(process.cwd(), 'components/AppTabBar.vue'), 'utf-8')
  check('tabBar 选中态统一用遮罩染色', /v-if="item.active"[\s\S]{0,80}?tab-icon-mask/.test(tabbar), true)
  check('tabBar 遮罩读取当前主色', /backgroundColor: settingStore\.primaryColor/.test(tabbar), true)

  const picker = readFileSync(join(process.cwd(), 'components/ColorPickerSheet.vue'), 'utf-8')
  check('颜色选择器登记到弹层栈', /pushLayer/.test(picker), true)
  check('颜色选择器有饱和度/明度区域', /class="cp-sv"/.test(picker), true)
  check('颜色选择器有独立色相条', /class="cp-hue"/.test(picker), true)
  check('颜色选择器不再显示拖动提示', /拖动色块和色相条选择颜色/.test(picker), false)

  // 分类 / 标签色板
  check('分类标签色板共 16 色', COLOR_PALETTE.length, 16)
  check(
    '分类标签色板颜色不重复',
    new Set(COLOR_PALETTE.map((c) => c.value.toUpperCase())).size,
    16
  )
  check('分类标签色板全是合法 hex', COLOR_PALETTE.every((c) => /^#[0-9A-F]{6}$/i.test(c.value)), true)
  check('默认色改为色板第一项', DEFAULT_COLOR, COLOR_PALETTE[0].value)

  for (const rel of ['components/CategoryEditorSheet.vue', 'components/TagEditorSheet.vue']) {
    const src = readFileSync(join(process.cwd(), rel), 'utf-8')
    check(`${rel} 复用颜色选择器`, /<ColorPickerSheet/.test(src), true)
    check(`${rel} 有自定义颜色入口`, /class="color-custom-row"/.test(src), true)
    check(`${rel} 仍是八列色板`, /calc\(\(100% - 56rpx\) \/ 8\)/.test(src), true)
    check(`${rel} 自定义字样是纯文本`, /color-custom-mark">自定义/.test(src), true)
    check(`${rel} 自定义字样没有做成 tag`, /color-custom-tag/.test(src), false)
    check(`${rel} 保留正在使用标签`, /color-custom-using">正在使用/.test(src), true)
    check(
      `${rel} 自定义文字在箭头前方`,
      /color-custom-right[\s\S]{0,120}?color-custom-mark[\s\S]{0,80}?color-custom-arrow/.test(src),
      true
    )
  }
}

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`)
if (fail > 0) process.exit(1)
