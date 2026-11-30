/**
 * 多选流水编辑标签时的「共有标签」计算 —— 纯函数
 *
 * ★ 为什么需要它 ★
 *   多选若干笔流水打开标签面板时，回显什么？
 *   只回显第一笔的标签，会让用户误以为其他人也有；
 *   全部合并，又会让「取消勾选」变得无法表达。
 *   正确做法是只回显**每一笔都有**的标签，然后按差异提交：
 *     · 新勾上的 → 加给每一笔
 *     · 取消勾选的共有标签 → 从每一笔移除
 *     · 本来就不共有的标签 → 不动
 *
 * ★ 为什么抽成纯函数 ★
 *   首页、全部交易、详情页的最近流水三处都要同一套语义，
 *   各写一遍迟早分叉；而且纯函数可以直接用 Node 测。
 */

/**
 * 多笔流水的共有标签 id（交集）。
 *
 * @param {Array<{tag_ids?: string[]}>} txns
 * @returns {string[]} 共有标签 id，顺序取第一笔的顺序
 */
export function commonTagIds(txns) {
  const list = Array.isArray(txns) ? txns : []
  if (list.length === 0) return []
  const first = Array.isArray(list[0].tag_ids) ? list[0].tag_ids : []
  return first.filter((id) => list.every((t) => Array.isArray(t.tag_ids) && t.tag_ids.includes(id)))
}

/**
 * 从「共有标签」到「最终勾选」的差异。
 *
 * @param {string[]} common 打开面板时的共有标签
 * @param {string[]} next 用户点确定时的选择
 * @returns {{added: string[], removed: string[]}}
 *   added   需要加给每一笔的
 *   removed 需要从每一笔移除的
 */
export function tagDiff(common, next) {
  const c = Array.isArray(common) ? common : []
  const n = Array.isArray(next) ? next : []
  return {
    added: n.filter((id) => !c.includes(id)),
    removed: c.filter((id) => !n.includes(id))
  }
}
