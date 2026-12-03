/**
 * 分类页 / 预算页的交互约定测试
 *
 *   node scripts/test-settings-swipe.mjs
 *
 * ★ 为什么要有这个测试 ★
 *   这几个交互都是「用户反馈里点名要的」，很容易在后续改版时被改回去：
 *     1. 子类别默认不展开（用户说「子类别不要默认展开」）
 *     2. 子类区左边不要竖线（用户说「左边一条竖线真丑陋」）
 *     3. 编辑弹层里要能删除（用户说「编辑里面也不可以删除，这是什么逻辑」）
 *     4. 右滑操作区在弹层关闭后要自动收起（用户说「编辑结束之后是不是应该收起」）
 *     5. 预算页的分类预算行也要右滑出「修改 / 删除」
 *
 *   这里用「真的编译一遍 SFC 模板 + 读 script 源码」来验，
 *   而不是只看某个字符串在不在 —— 前者能抓到
 *   「函数定义了但没在 return 里暴露」这类静默失效。
 *
 * ─────────────────────────────────────────────────────────────────
 * ★ 给后面加插槽断言的人：不要用 renderSlot 判断插槽内容 ★
 *
 *   写这个测试时踩过的坑：
 *   我本来想用「编译产物里有没有 renderSlot」来判断
 *   `<template #right>` 里的内容有没有进产物 —— 结果一直 false。
 *
 *   ★ 原因 ★
 *     renderSlot 是「组件自己定义 <slot> 占位」的产物，
 *     也就是「用别人组件的插槽」时才会出现。
 *     而 <template #right> 是「往别人组件的插槽里塞内容」——
 *     编译时这段内容被**直接内联**进父组件的 children 对象里，
 *     产物里既没有 renderSlot，也没有 "right" 这个字符串。
 *
 *   ★ 实测对照（三个文件编译后的产物）★
 *     components/HeaderAction.vue  定义了 <slot> 且有默认内容
 *         -> import 里有 renderSlot，且真的调用了 _renderSlot(
 *     pages/settings/category.vue 往 wd-swipe-action 的 #right 塞内容
 *         -> 没有 renderSlot，但有 _withModifiers(
 *     pages/settings/budget.vue   同上
 *         -> 没有 renderSlot，但有 _withModifiers(
 *
 *   ★ 所以判断插槽内容有没有进产物，要看内容本身 ★
 *     比如这里查 "编辑" / "删除" / swipe-edit 这些实际标记。
 *
 *   ★ 顺带一个更隐蔽的坑 ★
 *     就算编译产物的 **import 语句** 里有 renderSlot，
 *     也不代表插槽被用上了 —— 只要模板里出现过 <slot>，
 *     编译器就会把 renderSlot 一起 import 进来。
 *     要看它到底调没调，得查 `_renderSlot(` （带左括号），
 *     不能只查 `renderSlot` 这个词。
 *
 *   写别的组件的插槽断言时同理 ——
 *   先 dump 一遍编译产物看看长什么样，别凭直觉猜。
 * ─────────────────────────────────────────────────────────────────
 */

import { readFileSync } from 'fs'
import { join, dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import { parse, compileTemplate } from '@vue/compiler-sfc'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')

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

const CATEGORY = 'pages/settings/category.vue'
const CATEGORY_EDITOR = 'components/CategoryEditorSheet.vue'
const BUDGET = 'pages/settings/budget.vue'

function readFile(rel) {
  return readFileSync(join(ROOT, rel), 'utf-8')
}

function readTemplate(rel) {
  const { descriptor } = parse(readFile(rel), { filename: rel })
  return descriptor.template ? descriptor.template.content : ''
}

function readScript(rel) {
  const { descriptor } = parse(readFile(rel), { filename: rel })
  return descriptor.script ? descriptor.script.content : ''
}

function compile(rel) {
  const { descriptor } = parse(readFile(rel), { filename: rel })
  const res = compileTemplate({
    source: descriptor.template.content,
    filename: rel,
    id: rel
  })
  if (res.errors && res.errors.length) {
    throw new Error(`${rel} 编译失败: ${res.errors.map((e) => e.message || e).join('; ')}`)
  }
  return res.code
}

console.log('=== A. 子类别默认不展开 ===')

{
  const script = readScript(CATEGORY)

  // load() 里不能再有「默认展开第一个」的逻辑
  const loadFn = /async function load\(\)\s*\{([\s\S]*?)\n    \}/.exec(script)
  check('找得到 load()', !!loadFn, true)
  if (loadFn) {
    check(
      'load() 里不自动展开任何分类',
      /expandedIds\.value\s*=\s*\[/.test(loadFn[1]),
      false
    )
  }

  // expandedIds 的初值必须是空数组
  check('expandedIds 初值为空数组', /const expandedIds = ref\(\[\]\)/.test(script), true)
  check(
    'expandedIds 不被初始化成含 id 的数组',
    /expandedIds\s*=\s*ref\(\[[^\]]+\]\)/.test(script),
    false
  )
}

console.log('=== B. 子类区不要竖线 ===')

{
  const full = readFile(CATEGORY)

  // .children 里不能再有 border-left
  const childrenCss = /\.children\s*\{([^}]*)\}/.exec(full)
  check('找得到 .children 样式', !!childrenCss, true)
  if (childrenCss) {
    check('.children 没有 border-left', /border-left/.test(childrenCss[1]), false)
    // 子分类区不再铺灰色底，靠缩进与细分隔线表达层级
    check('.children 不再用灰色底', /var\(--app-card-2\)/.test(childrenCss[1]), false)
    check('.children 用白卡片背景', /var\(--app-card\)/.test(childrenCss[1]), true)
    check('.children 左侧缩进 96rpx', /padding:\s*0\s+28rpx\s+0\s+96rpx/.test(childrenCss[1]), true)
  }

  // 整页都不能再有 border-left（竖线就是它）
  check('页面里没有 border-left', /border-left/.test(full), false)
}

console.log('=== C. 编辑弹层不再放删除（删除统一走右滑） ===')

{
  const tpl = readTemplate(CATEGORY_EDITOR)
  const script = readScript(CATEGORY_EDITOR)

  // 删除入口从编辑弹层移除，改由列表右滑触发
  check('弹层里不再有删除入口', /删除这个分类/.test(tpl), false)
  check('弹层里不再绑 onDelete', /@click="onDelete"/.test(tpl), false)
  check('脚本里不再有 canDelete', /canDelete/.test(script), false)

  // 分类页仍然保留右滑删除
  const catTpl = readTemplate(CATEGORY)
  check('分类页仍有右滑删除', /swipe-delete[\s\S]{0,200}?@click\.stop="onDelete/.test(catTpl), true)
  check('分类管理页复用编辑组件', /<CategoryEditorSheet/.test(catTpl), true)

  // 右滑区多个按钮必须横向排（否则「删除」会被排到编辑下面裁掉）
  const app = readFile('App.vue')
  check(
    '全局右滑操作区横向 flex',
    /\.wd-swipe-action__left,[\s\S]{0,120}?\.wd-swipe-action__right\s*\{[\s\S]{0,120}?display:\s*flex/.test(app),
    true
  )
}

console.log('=== D. 右滑操作区自动收起 ===')

{
  const script = readScript(CATEGORY)
  const budgetScript = readScript(BUDGET)

  // 分类页：closeSwipe / closeAllSwipes
  check('分类页有 closeSwipe', /function closeSwipe\(/.test(script), true)
  check('分类页有 closeAllSwipes', /function closeAllSwipes\(/.test(script), true)
  check(
    '分类页 closeSwipe 在 return 里',
    /closeAllSwipes/.test(script.split('return {')[1] || ''),
    true
  )

  // 收起用的是 wd-swipe-action 的 'close' 状态
  check('收起时写入的是 close', /swipeStates\[[^\]]+\]\s*=\s*'close'/.test(script), true)

  // 四个时机都要收：
  //   1. 弹层关闭（取消）
  //   2. 保存成功
  //   3. 删除确认后
  //   4. onShow
  check('取消按钮用 close', /@click="close"/.test(readTemplate(CATEGORY_EDITOR)), true)
  /*
   * ★ 「关闭编辑弹层后右滑自动收起」怎么断言 ★
   *   这件事的实现方式不是把 closeAllSwipes() 写进 closeEditor()，
   *   而是挂了一个 watch(showEditor)：一旦弹层关闭就收。
   *
   *   为什么选 watch 而不是写在编辑器里：
   *     关弹层有两条路径 —— 点「取消」按钮、点遮罩由 v-model 置 false，
   *     以及保存/删除成功后组件自己关闭。
   *     写在页面单一路径里覆盖不全；挂在 watch 上所有路径都兜得住。
   *
   *   所以断言要盯「行为链路」而不是「某一行代码」：
   *     1. 有 watch 监听 showEditor
   *     2. 关闭分支里写入 'close'
   */
  check(
    '关闭弹层会收起右滑（watch 实现）',
    /watch\(showEditor,\s*\(open\)\s*=>\s*\{[\s\S]*?swipeStates\[[^\]]*\]\s*=\s*'close'/.test(script),
    true
  )
  check('编辑器保存成功后会关闭', /async function onSave[\s\S]*?close\(\)/.test(readScript(CATEGORY_EDITOR)), true)
  check('onDelete 里有 closeAllSwipes', /function onDelete[\s\S]*?closeAllSwipes\(\)/.test(script), true)
  check('有 onShow 且会收起右滑', /onShow\(\(\)\s*=>\s*\{[^}]*closeAllSwipes\(\)/s.test(script), true)
  check('switchType 里有 closeAllSwipes', /function switchType[\s\S]*?closeAllSwipes\(\)/.test(script), true)

  // 预算页同样
  check('预算页有 closeSwipe', /function closeSwipe\(/.test(budgetScript), true)
  check('预算页有 closeAllSwipes', /function closeAllSwipes\(/.test(budgetScript), true)
  check(
    '预算页关闭弹层会收起右滑（watch 实现）',
    /watch\(showEditor,\s*\(open\)\s*=>\s*\{[\s\S]*?swipeStates\[[^\]]*\]\s*=\s*'close'/.test(budgetScript),
    true
  )
  check('预算页 onShow 会收起右滑', /onShow\(\(\)\s*=>\s*\{[^}]*closeAllSwipes\(\)/s.test(budgetScript), true)
  check('预算页 removeBudget 里有 closeAllSwipes', /function removeBudget[\s\S]*?closeAllSwipes\(\)/.test(budgetScript), true)
}

console.log('=== E. 预算页：月预算 / 子预算右滑出「编辑 / 删除」 ===')

{
  const tpl = readTemplate(BUDGET)
  const script = readScript(BUDGET)

  check('用了 wd-swipe-action', /<wd-swipe-action/.test(tpl), true)
  check('子预算右滑区有「编辑」', /swipe-action-text">编辑</.test(tpl), true)
  check('右滑区有「删除」', /swipe-action-text">删除</.test(tpl), true)
  check('编辑绑到 editCategoryBudget', /@click\.stop="editCategoryBudget\(b\)"/.test(tpl), true)
  check('删除绑到 removeBudget', /@click\.stop="removeBudget\(b\)"/.test(tpl), true)
  // 月预算也可以右滑编辑 / 删除；未设置时显示占位页与设置按钮
  check(
    '月预算也包了 wd-swipe-action',
    /<wd-swipe-action[\s\S]{0,160}?swipeStates\[totalBudget\.id\]/.test(tpl),
    true
  )
  check('月预算右滑编辑绑定 editTotalBudget', /@click\.stop="editTotalBudget"/.test(tpl), true)
  check('月预算右滑删除绑定 removeBudget', /removeBudget\(totalBudget\)/.test(tpl), true)
  check('已设置时不再显示「修改」文字', /totalBudget \? '修改'/.test(tpl), false)
  check('未设置时显示空态并保留设置按钮', /<EmptyState[\s\S]{0,400}?action-text="设置月预算"/.test(tpl), true)
  check('没有预算时整页只显示占位', /v-if="!totalBudget"[\s\S]{0,200}?还没有预算/.test(tpl), true)
  // 点整行仍然进详情页
  check('点整行仍然进详情页', /@click="goBudgetDetail\(b\)"/.test(tpl), true)

  // 行内的「修改 / 删除」文字按钮要撤掉（换成右滑了）
  check('不再有行内修改按钮', /cat-budget-edit/.test(tpl), false)
  check('不再有行内删除按钮', /cat-budget-del/.test(tpl), false)
  check('编辑弹层不再有删除预算入口', /onDeleteFromEditor/.test(script), false)

  check('预算页有 swipeStates', /const swipeStates = reactive\(\{\}\)/.test(script), true)
  check(
    'swipeStates 在 return 里',
    /swipeStates/.test(script.split('return {')[1] || ''),
    true
  )
}

console.log('=== 模板真的能编译 ===')

{
  /**
   * ★ 为什么要编译一遍 ★
   *   插槽内容（#right 里的东西）在编译后会被内联进组件的 children 对象里，
   *   源码里写了不等于编译后还在 —— 模板写坏了编译期就会报错。
   *   所以这里真的编译一遍，确认：
   *     1. 模板能编译（没写坏）
   *     2. 右滑区的内容确实进了产物（而不是被丢掉了）
   *
   * ★ 为什么查 "编辑" / swipe-edit 而不是 renderSlot ★
   *   renderSlot 是「组件自己定义 <slot> 占位」的产物，
   *   <template #right> 是「往别人组件的插槽里塞内容」，
   *   编译时这段内容被直接内联进父组件的 children 对象里，
   *   产物里既没有 renderSlot 也没有 "right" 字样。
   *   详见文件头的那段说明。
   */
  const code1 = compile(CATEGORY)
  check('分类页模板编译产物非空', code1.length > 0, true)
  check('分类页模板里有右滑的「编辑」', /"编辑"/.test(code1), true)
  check('分类页模板里有右滑的「删除」', /"删除"/.test(code1), true)
  check('分类页模板里有 swipe-edit 类', /swipe-edit/.test(code1), true)
  check('分类页模板里有 swipe-delete 类', /swipe-delete/.test(code1), true)
  // 插槽里的 @click.stop 会被编译成 onClick: _withModifiers(...)
  check('分类页模板里右滑按钮的 click 带了 stop', /_withModifiers/.test(code1), true)
  // 删除入口已从编辑弹层移除，统一走列表右滑
  check('编辑组件模板里不再有删除入口', /"删除这个分类"/.test(compile(CATEGORY_EDITOR)), false)

  const code2 = compile(BUDGET)
  check('预算页模板编译产物非空', code2.length > 0, true)
  check('预算页模板里有右滑的「编辑」', /"编辑"/.test(code2), true)
  check('预算页模板里有右滑的「删除」', /"删除"/.test(code2), true)
  check('预算页模板里有 swipe-edit 类', /swipe-edit/.test(code2), true)
  check('预算页模板里有 swipe-delete 类', /swipe-delete/.test(code2), true)
}

console.log('=== F. 其余管理页：右滑统一编辑 / 删除，编辑弹层不再重复删除 ===')

{
  const tagEditor = readTemplate('components/TagEditorSheet.vue')
  const cyclePanel = readTemplate('components/CyclePanel.vue')
  const reimburse = readFile('pages/loan/reimburse.vue')
  const manage = readFile('pages/loan/manage.vue')

  check('标签编辑弹层不再有删除入口', /删除这个标签/.test(tagEditor), false)
  check('周期编辑面板不再有删除按钮', /panel-delete|@click="onDelete"/.test(cyclePanel), false)

  check('待报销右滑有编辑', /onSwipeEdit/.test(reimburse), true)
  check('待报销右滑有删除', /onSwipeDelete/.test(reimburse), true)
  check('待报销编辑复用记账面板', /<TxnPanel/.test(reimburse), true)
  check('待报销删除有二次确认', /删除这笔待报销流水/.test(reimburse), true)

  check('借出借入组头不再右滑', /class="person-swipe"/.test(manage), false)
  check(
    '手动结清按钮右侧有收回 / 归还按钮',
    /person-actions[\s\S]{0,500}?class="settle-btn"[\s\S]{0,500}?class="quick-back-btn"/.test(manage),
    true
  )
  check('收回 / 归还按钮只在未结清时显示', /v-if="!g\.settled" class="person-actions"/.test(manage), true)
  check('按钮打开快捷收回 / 归还', /openBackPanelFor\(g\)/.test(manage), true)
  check('未结清流水支持右滑编辑 / 删除', /onSwipeEdit/.test(manage) && /onSwipeDelete/.test(manage), true)
  check('已结清段禁用流水右滑', /:disabled="ep\.settled"/.test(manage), true)
  check('未结清流水复用 TxnSwipeActions（不显示标签）', /<TxnSwipeActions[\s\S]{0,120}?:show-tag="false"/.test(manage), true)
  check('快捷面板预填未结清金额', /amount_cents:\s*amount/.test(manage), true)
  check('快捷面板预填默认账户', /defaultAccountId/.test(manage), true)
}

console.log('=== G. 详情页流水右滑 / 右滑状态返回优先收起 ===')

{
  const recent = readFile('components/RecentTxnList.vue')
  check('详情页流水接入 TxnSwipeActions', /<TxnSwipeActions/.test(recent), true)
  check('详情页流水右滑编辑', /onSwipeEdit/.test(recent) && /<TxnPanel/.test(recent), true)
  check('详情页流水右滑标签', /onSwipeTag/.test(recent), true)
  check('详情页流水右滑删除', /onSwipeDelete/.test(recent) && /deleteTransaction\(/.test(recent), true)
  check('详情页组件自己登记右滑弹层栈', /'recentTxnSwipe'/.test(recent), true)

  const swipeUtil = readFile('utils/swipeState.js')
  check('有统一的收起右滑工具', /export function closeOpenSwipes/.test(swipeUtil), true)
  check('有页面点击自动收起右滑的工具', /export function bindSwipeAutoClose/.test(swipeUtil), true)
  check('自动收起监听捕获阶段', /addEventListener\('click', onClick, true\)/.test(swipeUtil), true)
  check(
    '自动收起延后到 0ms，避免抢在按钮 click 前卸载',
    /setTimeout\(\(\) => \{[\s\S]{0,80}?closeOpenSwipes\(states\)/.test(swipeUtil),
    true
  )

  const swipePages = [
    'pages/index/index.vue',
    'pages/txn/list.vue',
    'pages/settings/category.vue',
    'pages/settings/budget.vue',
    'pages/settings/tag.vue',
    'pages/settings/cycle.vue',
    'pages/loan/reimburse.vue',
    'pages/loan/manage.vue',
    'pages/account/index.vue'
  ]
  for (const rel of swipePages) {
    const src = readFile(rel)
    check(
      `${rel} 返回时弹层优先于右滑`,
      /onBackPress\(\(\) => \{[\s\S]{0,240}?if \(handleBackPress\(\)\) return true[\s\S]{0,240}?if \(closeOpenSwipes\(swipeStates\)\) return true/.test(src),
      true
    )
    check(`${rel} 点击页面任意位置自动收起右滑`, /bindSwipeAutoClose\(swipeStates\)/.test(src), true)
  }
  check(
    '详情页组件点击页面任意位置自动收起右滑',
    /bindSwipeAutoClose\(swipeStates\)/.test(recent),
    true
  )

  const home = readFile('pages/index/index.vue')
  check('首页概览预算不再用灰色底', /\.ov-budgets\s*\{[^}]*var\(--app-card-2\)/.test(home), false)

  // 防止再出现「调用了没定义的 closeSwipe」导致右滑按钮点了没反应
  const tagPage = readFile('pages/settings/tag.vue')
  check('标签页右滑动作直接写 close', /swipeStates\[tag\.id\] = 'close'/.test(tagPage), true)
  check('标签页没有未定义的 closeSwipe 调用', /closeSwipe\(/.test(tagPage), false)
  const cyclePage = readFile('pages/settings/cycle.vue')
  check('周期页右滑动作直接写 close', /swipeStates\[c\.id\] = 'close'/.test(cyclePage), true)
  check('周期页没有未定义的 closeSwipe 调用', /closeSwipe\(/.test(cyclePage), false)
}

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`)
if (fail > 0) process.exit(1)
