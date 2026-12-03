/**
 * 账户页「设为默认账户」= 右滑 -> 点「设为默认」
 *
 *   node scripts/test-account-default-longpress.mjs
 *
 * ★ 背景（用户需求变更）★
 *   用户最初要求从右滑改成长按；后来又明确要求改回右滑：
 *   「设置账户页右滑设为默认而不是长按，已经是默认账户的不能右滑」。
 *   所以本测试现在锁新口径：
 *     1. 账户行重新包 wd-swipe-action，右滑露出「设为默认」
 *     2. 默认账户 / 组合账户禁用右滑
 *     3. 长按那一套（rowPress / touch 三件套）删干净
 *     4. 点右滑按钮先收起右滑，再弹确认框
 *     5. 返回键 / 侧滑先收起右滑
 *     6. setDefault 的写库口径不变
 */

import fs from 'fs'
import path from 'path'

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

const ROOT = path.resolve(import.meta.dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

const stripComments = (s) =>
  s
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')

const page = read('pages/account/index.vue')
const tpl = stripComments((page.match(/<template>([\s\S]*)<\/template>/) || [])[1] || '')
const script = stripComments((page.match(/<script>([\s\S]*?)<\/script>/) || [])[1] || '')
const style = stripComments((page.match(/<style[^>]*>([\s\S]*)<\/style>/) || [])[1] || '')
const about = read('pages/settings/about.vue')

console.log('=== 1. 右滑设为默认 ===')

check('账户行重新使用 wd-swipe-action', /<wd-swipe-action/.test(tpl), true)
check('右滑区在账户列表里', /class="acc-swipe"/.test(tpl), true)
check(
  '右滑区绑定设为默认',
  /<template\s+#right>[\s\S]{0,600}?onSetDefaultSwipe\(acc\)/.test(tpl),
  true
)
check('右滑按钮文案是「设为默认」', /swipe-action-text">设为默认</.test(tpl), true)
check('按钮点击走 onSetDefaultSwipe', /@click\.stop="onSetDefaultSwipe\(acc\)"/.test(tpl), true)
check(
  '默认账户 / 组合账户禁用右滑',
  /:disabled="acc\.id === defaultAccountId \|\| acc\.isCombo"/.test(tpl),
  true
)
check('有 swipeStates 状态', /const swipeStates = reactive\(\{\}\)/.test(script), true)
check('swipeStates 暴露给模板', /swipeStates/.test(script.split('return {')[1] || ''), true)

console.log('\n=== 2. 长按那一套已删除 ===')

check('没有平台 @longpress', /@longpress=/.test(tpl), false)
check('没有 touch 三件套', /@touchstart="onRowTouchStart\(acc/.test(tpl), false)
check('没有 rowPress 控制器', /createRowPressController\(/.test(script), false)
check('没有 onAccountLongPress', /onAccountLongPress/.test(script), false)
check('点击仍是 onAccountTap', /@click="onAccountTap\(acc\)"/.test(tpl), true)
check(
  '点右滑按钮先收起右滑',
  /async function onSetDefaultSwipe\(acc\)\s*\{[\s\S]{0,200}?swipeStates\[acc\.id\] = 'close'/.test(script),
  true
)
check(
  '收起后再弹确认框',
  /swipeStates\[acc\.id\] = 'close'[\s\S]{0,500}?await confirmDialog\(\{[\s\S]{0,200}?title:\s*'设为默认账户？'/.test(script),
  true
)
check('确认框带账户名', /content:\s*`[^`]*\$\{acc\.name\}/.test(script), true)

console.log('\n=== 3. 返回时弹层优先于右滑 ===')

check('引入 closeOpenSwipes', /closeOpenSwipes/.test(script), true)
check(
  'onBackPress 先收弹层再收右滑',
  /onBackPress[\s\S]{0,200}?if \(handleBackPress\(\)\) return true[\s\S]{0,200}?if \(closeOpenSwipes\(swipeStates\)\) return true/.test(script),
  true
)

console.log('\n=== 4. 设为默认的逻辑仍然完整 ===')

check(
  'setDefault 写 settingStore.update({ defaultAccountId })',
  /await settingStore\.update\(\{\s*defaultAccountId:\s*acc\.id\s*\}\)/.test(script),
  true
)
check('已经是默认账户时给提示', /已经是默认账户了/.test(script), true)
check('组合账户仍然被拦住', /if\s*\(acc\.isCombo\)/.test(script), true)
check('设置成功后 toast 带上账户名', /已设为默认：\$\{acc\.name\}/.test(script), true)

console.log('\n=== 5. 样式与说明文案 ===')

check('有 .acc-swipe 包裹层样式', /\.acc-swipe\s*\{/.test(style), true)
check('有 .swipe-default 按钮样式', /\.swipe-default\s*\{/.test(style), true)
check('行分隔线按 wrapper 的 last-child 处理', /\.acc-swipe:last-child \.acc-item/.test(style), true)
check('关于页说明改成「右滑账户」', /右滑账户可设为默认/.test(about), true)
check('关于页不再说「长按账户」', /长按账户可设为默认/.test(about), false)

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`)
if (fail > 0) process.exit(1)
