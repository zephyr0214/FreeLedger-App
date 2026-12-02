/**
 * 「从底部 tabBar 进入统计页」的标记
 *
 * ★ 解决什么问题 ★
 *   统计页 onShow 有两个来源：
 *     1) 从 tabBar 切过来（用户主动进入）→ 应回到默认筛选 / 本月；
 *     2) 从统计页点进某个页面再返回 → 应保留刚才的筛选条件。
 *   uni-app 的 onShow 不区分这两种情况，只看页面栈也分不出来
 *   （两种情况页面栈都回到 1 层）。
 *
 * ★ 做法 ★
 *   AppTabBar 在点击「统计」时先打一个时间戳；
 *   统计页 onShow 消费一次：
 *     有标记 → 这次是 tabBar 进入 → 重置；
 *     没标记 → 从子页面返回 → 保留。
 *   模块级变量即可：两者在同一 JS 运行时里，且不需要持久化。
 */

let markedAt = 0

/** tabBar 点击「统计」时调用（切换页面前） */
export function markStatsTabClick() {
  markedAt = Date.now()
}

/**
 * 统计页 onShow 消费标记。
 *
 * ★ 为什么要 TTL ★
 *   如果 switchTab 失败，标记会留在内存里；
 *   下一次 onShow 可能是从子页面返回，不能被误判成 tabBar 进入。
 *   5 秒足够完成一次 tab 切换，也短到不会等到下一次无关的 onShow。
 *
 * @returns {boolean} 这次 onShow 是否由 tabBar 点击触发
 */
export function consumeStatsTabClick(ttlMs = 5000) {
  if (!markedAt) return false
  const fresh = Date.now() - markedAt <= ttlMs
  markedAt = 0
  return fresh
}
