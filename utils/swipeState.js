/**
 * 列表右滑状态工具
 *
 * ★ 为什么需要 ★
 *   多个页面用 `wd-swipe-action`，侧滑返回 / 安卓返回键时：
 *   如果某一行还露着「编辑 / 删除」，用户的本意是「先收起它」，
 *   而不是直接退出整个页面。
 *   页面 onBackPress 先交给 handleBackPress() 收弹层，
 *   没有弹层时再调用 closeOpenSwipes(swipeStates) 收起右滑并消费本次返回。
 *
 * ★ 为什么用字符串判断 ★
 *   wd-swipe-action 的 v-model 是 'left' | 'close' | 'right'；
 *   初始 undefined 也算收起。这里不依赖具体组件，纯对象状态。
 */

/**
 * 页面任意点击时自动收起右滑。
 *
 * ★ 为什么监听 document 的捕获阶段 ★
 *   右滑按钮和页面里的不少按钮都用了 `@click.stop`（避免触发行点击），
 *   冒泡到页面根节点的 handler 根本收不到这些点击。
 *   捕获阶段在 `.stop` 之前执行，才能覆盖「点按钮 / 点空白 / 点其他行」。
 *
 * ★ 为什么延迟到 setTimeout ★
 *   如果在捕获阶段同步把 modelValue 改成 'close'，Vue 可能在本轮事件
 *   派发结束前就重渲染并收起右滑区，按钮自己的 click handler 会丢失。
 *   推迟到 0ms，让按钮先完成「编辑 / 删除 / 弹窗」逻辑，再统一收起。
 *
 * @param {object} states 页面的 swipeStates（reactive 对象）
 * @returns {() => void} 页面卸载时解绑
 */
export function bindSwipeAutoClose(states) {
  if (typeof document === 'undefined' || !document.addEventListener) {
    return () => {}
  }
  let timer = null
  const onClick = () => {
    if (!hasOpenSwipe(states)) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      closeOpenSwipes(states)
    }, 0)
  }
  document.addEventListener('click', onClick, true)
  return () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    document.removeEventListener('click', onClick, true)
  }
}

/** 是否有任意一行处于展开状态 */
export function hasOpenSwipe(states) {
  if (!states || typeof states !== 'object') return false
  return Object.keys(states).some((key) => {
    const v = states[key]
    return v && v !== 'close'
  })
}

/**
 * 收起所有展开的右滑行。
 * @returns {boolean} 是否确实收起了至少一行（页面 onBackPress 用它决定是否消费返回）
 */
export function closeOpenSwipes(states) {
  if (!states || typeof states !== 'object') return false
  let changed = false
  for (const key of Object.keys(states)) {
    const v = states[key]
    if (v && v !== 'close') {
      states[key] = 'close'
      changed = true
    }
  }
  return changed
}
