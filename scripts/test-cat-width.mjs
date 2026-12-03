/**
 * 分类固定四行 + 「更多」按钮的分配规则验证
 *
 *   node scripts/test-cat-width.mjs
 *
 * 规则：
 *   - 固定四行，每行 7 个位置（最多 28 个）
 *   - 分类 ≤ 27 个：全部直接显示，不需要「更多」
 *   - 分类 > 27 个：前 27 个直接显示，第 28 个位置是「更多」
 */

const CAT_SLOTS = 28
const PER_ROW = 7
const ROWS = 4
const DIRECT_MAX = 27

/** 按规则分配，返回每行实际占用的位置数（最后一项可能是「更多」占位） */
function splitRows(catCount) {
  const hasMore = catCount > DIRECT_MAX
  const direct = hasMore ? DIRECT_MAX : Math.min(catCount, CAT_SLOTS)
  const rows = new Array(ROWS).fill(0)

  for (let i = 0; i < direct; i++) {
    rows[Math.floor(i / PER_ROW)] += 1
  }
  if (hasMore) rows[ROWS - 1] += 1

  return rows
}

let fail = 0

console.log('=== 分配规则 ===')
for (const n of [0, 1, 5, 7, 8, 15, 27, 28, 50]) {
  const rows = splitRows(n)
  const direct = n <= DIRECT_MAX ? n : DIRECT_MAX
  const more = n > DIRECT_MAX
  const hasMoreSlot = more && rows[ROWS - 1] > (direct % PER_ROW || PER_ROW)

  console.log(
    `  ${String(n).padStart(2)} 个 -> ` +
    rows.map((r, i) => `第${i + 1}行 ${r} 个`).join(', ') +
    `  (直接显示 ${direct}, ${more ? '有更多按钮' : '无更多按钮'})`
  )

  // 断言 1：恒为四行结构（后面的行可能为空）
  if (rows.length !== ROWS) {
    console.log('    ✗ 不是四行结构')
    fail++
  }
  // 断言 2：每行不超过 7 个位置
  if (rows.some((r) => r > PER_ROW)) {
    console.log('    ✗ 单行超过 7 个')
    fail++
  }
  // 断言 3：直接显示的数量正确
  const shown = rows.reduce((a, b) => a + b, 0) - (hasMoreSlot ? 1 : 0)
  if (shown !== direct) {
    console.log(`    ✗ 实际显示 ${shown} 个，应为 ${direct} 个`)
    fail++
  }
  // 断言 4：总位置不超过 28
  if (rows.reduce((a, b) => a + b, 0) > CAT_SLOTS) {
    console.log('    ✗ 总位置超过 28')
    fail++
  }
  // 断言 5：超出时必须有「更多」按钮
  if (more && !hasMoreSlot) {
    console.log('    ✗ 分类超量但没有「更多」按钮')
    fail++
  }
  // 断言 6：未超量时不能有「更多」按钮
  if (!more && hasMoreSlot) {
    console.log('    ✗ 分类未超量却出现「更多」按钮')
    fail++
  }
}

console.log(fail === 0 ? '\n全部通过' : `\n${fail} 处异常`)
if (fail > 0) process.exit(1)
