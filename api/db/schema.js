/**
 * 建表 DDL —— v1
 *
 * 约定：
 *   - 金额一律整数「分」，字段名以 _cents 结尾
 *   - 主键统一 TEXT uuid，便于导入合并时不冲突
 *   - 时间：occurred_at (UTC 毫秒) + occurred_day / month_key / year_key 冗余键
 *   - 删除一律软删除 deleted_at，用于撤销与恢复
 */

export const SCHEMA_VERSION = 26

/**
 * 「对账」固定分类（v4 起）
 *
 * 用户直接改账户余额时，差额必须记一笔「对账支出 / 对账收入」，
 * 这样余额公式（期初 + 收入 - 支出）才成立、账也对得上。
 *
 * 这两条是**固定的一级分类**（parent_id = NULL）：
 *   - 分类管理里不能改名、不能删除；图标和颜色可以改
 *   - expense 类型下叫「对账支出」，income 类型下叫「对账收入」
 *
 * 放在 schema.js 是为了让 api/category.js 和 api/db/index.js（迁移 v4）
 * 共用同一份定义，避免两处各写一遍、改了一处忘了另一处。
 */
export const RECONCILE_CATEGORIES = [
  { type: 'expense', name: '对账支出', icon: 'more', color: '#969799' },
  { type: 'income', name: '对账收入', icon: 'more', color: '#969799' }
]

/**
 * 旧结构的一级分类名（v3 及以前）
 *
 * 旧结构是「对账调整」一级 → 下面挂「对账支出」「对账收入」两个二级。
 * 迁移 v4 负责把它拆成两个独立的一级分类。
 */
export const RECONCILE_LEGACY_NAME = '对账调整'

/**
 * 「系统分类」—— 固定分类组（v14 起，v18 起改名）
 *
 * ★ 为什么要有这个父级 ★
 *   用户要求分类页里把这几个「系统自己用的、用户不能改」的分类收进
 *   一个固定的一级分类里：
 *     支出：借出、借款归还、对账支出
 *     收入：借入、借款收回、对账收入
 *   之前「对账支出 / 对账收入」是各自独立的一级分类，
 *   和用户自己的分类混排在一起，看着像可以随便改的普通分类。
 *
 * ★ 名字从「系统预置分类」改成「系统分类」（v18 起）★
 *   名字更短、也更准确（这一组不只是「预置」，而是系统占用的）。
 *   老库里已有的旧名字由 syncDefaultCategories() 改名迁过去；
 *   api/db/index.js 里 v14 / v15 / v16 三条历史迁移仍然要能查到**旧名** ——
 *   它们面对的是还没改名老数据，只按新名查会以为这一组不存在，
 *   于是另建一条空组，把固定子类劈成两半。
 *
 * ★ 两种 type 各有一组 ★
 *   category 表用 type 区分收支，同一个父级不能同时挂两种 type 的子类，
 *   所以「系统分类」在 expense 和 income 下各是一条独立的一级分类
 *   （名字相同、type 不同），它们下面的固定子类各自归位。
 *
 * ★ 固定子类不可改名/删除，但图标和颜色可改 ★
 *   「对账支出 / 对账收入」是余额对账的记账口径，
 *   「借出 / 借入」是借入借出管理的记账口径，
 *   都被 api/category.js 的 isFixedCategory() 拦住，分类管理里不能改名/删除。
 *
 * 放在 schema.js 是为了让 api/category.js（运行时兜底创建 / 名字同步）
 * 和 api/db/index.js（迁移 v14）共用同一份定义，避免两处不同步。
 */
export const SYSTEM_PRESET_GROUP_NAME = '系统分类'

/**
 * 这一组分类的**旧名字**（v14 ~ v17 用过）
 *
 * 只给「迁移 / 同步」用：老库里存的是旧名，改代码里的常量不影响已存在的数据，
 * 要靠一次 UPDATE 把旧名改成新名。
 */
export const SYSTEM_PRESET_LEGACY_NAME = '系统预置分类'

/**
 * 「系统分类」父级可能用过的全部名字。
 *
 * ★ 为什么结算/借款 SQL 必须同时认父级 ★
 *   六类结算差额和四类借还分类只能按名字匹配，但用户是可以
 *   自建同名分类的（分类表没有唯一约束）。只看名字的话，
 *   用户建一个「报销坏账」支出分类，它的流水就会被排除出账户余额；
 *   建一个「借入」收入分类，负债会凭空变大。
 *   所以判定条件必须是「名字对 + 父级是系统分类」。
 */
export const SYSTEM_PRESET_GROUP_NAMES = [
  SYSTEM_PRESET_GROUP_NAME,
  SYSTEM_PRESET_LEGACY_NAME
]

/** 「系统分类」父级（按 type 各一条） */
export const SYSTEM_PRESET_GROUPS = {
  expense: { name: SYSTEM_PRESET_GROUP_NAME, type: 'expense', icon: 'more', color: '#969799' },
  income: { name: SYSTEM_PRESET_GROUP_NAME, type: 'income', icon: 'more', color: '#969799' }
}

/**
 * 「系统分类」下的固定子类
 *
 * icon 是语义 key（lend / borrow / more…），写入时由
 * api/category.js 的 writeIcon() 转成 Unicode emoji 码点（v24 起）。
 *
 * ★ sort 从 900 起 —— 为什么要这么大 ★
 *   `listCategories()` 是**扁平的**一张表（一级 + 二级混在一起），
 *   按 `sort ASC, created_at ASC` 排序。而记账面板的
 *   `defaultCategoryId` 取「第一个没有二级的一级分类/二级分类」。
 *
 *   如果这里的 sort 写成 0 / 1，它们就会和用户自己的分类
 *   （也是从 0 开始编号）混在一起排到最前面 ——
 *   后果是「新建一笔支出，默认分类变成『借出』」，
 *   用户莫名其妙地把日常开销记成借出。
 *
 *   所以固定子类统一用 900+ 的大 sort：
 *   在各自父级下它们仍然按 900、901 的顺序显示（顺序不变），
 *   但在整张扁平表里永远排在用户分类后面。
 *   父级「系统分类」用 999，比子类更靠后（见 SYSTEM_PRESET_GROUPS 的用法）。
 */
export const SYSTEM_PRESET_CHILDREN = [
  // 支出方向：借出（钱借出去）、借款归还（把借来的还回去）
  { type: 'expense', name: '借出', icon: 'lend', color: '#FF8F1F', sort: 900 },
  { type: 'expense', name: '借款归还', icon: 'borrow', color: '#07C160', sort: 901 },
  { type: 'expense', name: '对账支出', icon: 'more', color: '#969799', sort: 902 },
  // 收入方向：借入（钱借进来）、借款收回（借出去的收回来）
  { type: 'income', name: '借入', icon: 'borrow', color: '#07C160', sort: 900 },
  { type: 'income', name: '借款收回', icon: 'lend', color: '#FF8F1F', sort: 901 },
  { type: 'income', name: '对账收入', icon: 'more', color: '#969799', sort: 902 },

  /*
   * ★ 借出结清的两个派生分类（v19 起）★
   *   借出管理页里，某个人的钱不是「一分不差还回来」的情况很常见：
   *     少还了 -> 差额是坏账   （expense「借出坏账」）
   *     多还了 -> 差额算利息   （income 「借出利息」）
   *   这两笔平时是「手动结清」自动生成的，但用户明确要求
   *   **所有系统分类都要能手动记账 / 让 AI 记账**，所以不再是 hidden。
   *
   *   ★ 能选 ≠ 该选 ★
   *     它们仍然锁死（不可改名/删除），也仍然带「人员」语义：
   *     记账面板选中它们时备注变成「人员」且必填，
   *     因为「谁的坏账」不写清楚，这笔账就没法归到任何人头上。
   *
   *   ★ 为什么它们不能被 exclude_from_stats 排除 ★
   *     反过来 —— 这两笔**必须计入收支**：
   *     坏账是实实在在的损失，利息是实实在在的收益，
   *     用户要求「这两笔也计入收支」。所以结清时写入的两笔
   *     exclude_from_stats = 0。
   */
  { type: 'expense', name: '借出坏账', icon: 'more', color: '#FA5151', sort: 904 },
  { type: 'income', name: '借出利息', icon: 'chart', color: '#FF8F1F', sort: 904 },

  /*
   * ★ 借入结清的两个派生分类（与借出侧对称）★
   *   借入方向和借出方向是同一件事的两面，用户在借入管理页
   *   同样会遇到「还不齐 / 还多了」：
   *     还不齐（我还欠对方）-> 债务被勾销 -> 收入「借入未还」
   *     还多了（我多付了）   -> 多付的是利息 -> 支出「借入利息」
   *
   *   ★ 为什么 未还 是收入、利息 是支出 ★
   *     借出侧：少还的差额是我的**损失**（坏账，支出），
   *             多还的差额是我的**收益**（利息，收入）。
   *     借入侧正好反过来：少还的差额是我的**收益**（不用还了，收入），
   *             多还的差额是我的**损失**（多付的利息，支出）。
   *     类型跟着「对用户的经济意义」走，不跟着分类名字的字面方向走 ——
   *     否则统计页会显示「我多还了钱，本月收入反而增加」。
   *
   *   和借出侧一样：不 hidden（用户要求所有系统分类可选），
   *   但保持固定（不可改名/删除）+ 人员语义（备注即人员、必填）。
   */
  { type: 'income', name: '借入未还', icon: 'more', color: '#FA5151', sort: 905 },
  { type: 'expense', name: '借入利息', icon: 'chart', color: '#FF8F1F', sort: 905 },

  /*
   * ★ 报销的三个派生分类（v21 起）★
   *   报销管理页点「报销」时自动写入，用户/ AI 都不能手动选
   *   （见 api/reimburse.js 的 isReimburseInternalCategory）。
   *
   *   到账     收入  实报金额进报销账户（exclude_from_stats=1，不重复计收支）
   *   坏账     支出  实报 < 垫付的差额（我的损失，计入收支）
   *   盈余     收入  实报 > 垫付的差额（多拿到的，计入收支）
   */
  { type: 'income', name: '报销到账', icon: 'refund', color: '#26A69A', sort: 906 },
  { type: 'expense', name: '报销坏账', icon: 'more', color: '#FA5151', sort: 907 },
  { type: 'income', name: '报销盈余', icon: 'chart', color: '#26A69A', sort: 908 }
]

/**
 * 用户分类不能使用的保留名。
 *
 * 这些都是「系统分类」下的固定子类名，业务代码按名字识别借还、
 * 结算差额和报销口径。允许用户再建一个同名分类，会让同名流水
 * 被误当成系统口径（余额/负债直接算错），所以创建和改名时统一拦掉。
 *
 * ★ 只拦名字，不拦层级 ★
 *   账户/借款的 SQL 只看分类名（历史原因，id 会随导入变化），
 *   所以哪怕用户把同名分类挂在别的一级下面，也一样会被误判。
 */
export const RESERVED_CATEGORY_NAMES = [
  SYSTEM_PRESET_GROUP_NAME,
  SYSTEM_PRESET_LEGACY_NAME,
  ...SYSTEM_PRESET_CHILDREN.map((c) => c.name)
]

/**
 * 借入借出四类分类的名字（按方向配对）
 *
 * ★ 为什么按「方向」而不是按「借贷」命名 type ★
 *   一笔借出：钱从我账户出去 -> type = expense（挂在支出下）
 *   借款收回：钱回到我账户   -> type = income （挂在收入下）
 *   一笔借入：钱进我账户     -> type = income （挂在收入下）
 *   借款归还：钱从我账户出去 -> type = expense（挂在支出下）
 *
 *   所以「借出管理」页要同时看 expense 的「借出」和 income 的「借款收回」，
 *   「借入管理」页要同时看 income 的「借入」和 expense 的「借款归还」。
 *   下面这份定义就是给页面算「当前借出 / 当前借入」用的。
 */
export const LOAN_CATEGORY_NAMES = {
  /** 借出：钱借出去（支出） */
  lendOut: { name: '借出', type: 'expense' },
  /** 借款收回：借出去的钱收回来（收入） */
  lendBack: { name: '借款收回', type: 'income' },
  /** 借入：钱借进来（收入） */
  borrowIn: { name: '借入', type: 'income' },
  /** 借款归还：把借来的还回去（支出） */
  borrowBack: { name: '借款归还', type: 'expense' }
}

/**
 * 借出「手动结清」时自动生成的两个派生分类（v19 起）
 *
 * ★ 什么时候用 ★
 *   借出管理页里，某个人的「借出 - 借款收回」不为 0 时点「手动结清」：
 *     · 差额 > 0（对方少还）→ 记一笔支出「借出坏账」，钱没了
 *     · 差额 < 0（对方多还）→ 记一笔收入「借出利息」，算利息
 *   两笔都是系统自动写的，用户不能手动记、AI 也不能选。
 *
 * ★ 为什么账户要跟原来的借出一致 ★
 *   用户原话「借出坏账账户与借出账户一致，借款利息与归还账户一致」——
 *   坏账要从当初借出的那个账户「核销」，利息要回到收钱的那个账户，
 *   否则账户余额会和现实的现金/银行卡对不上。
 */
/**
 * 「只由系统写入」的分类名（v21 起）
 *
 * 借入借出/报销的结清与差额分类：它们的金额、账户、备注都是
 * 结算逻辑算出来的，用户手动记或让 AI 记都会把那套自动计算搞乱。
 * 另外「对账支出 / 对账收入」也只能由修改账户余额时自动生成，
 * 手动记账/AI 速记选到会让对账口径和流水对不上。
 * 所以记账面板与 AI 侧统一用这个清单过滤掉它们（用户要求第 9 条）。
 *
 * ★ 为什么定义在 schema.js ★
 *   api/reimburse.js 与 api/aiParse.js 都要用；放这里两边都只依赖
 *   一个不 import 任何业务模块的文件，不会造出循环依赖。
 */
export const INTERNAL_ONLY_CATEGORY_NAMES = [
  '借入利息', '借出坏账', '借出利息', '借入未还',
  '报销坏账', '报销盈余', '报销到账',
  ...RECONCILE_CATEGORIES.map((c) => c.name),
  RECONCILE_LEGACY_NAME
]

/**
 * 报销相关的两个固定分类（v21 起）
 *
 * ★ 什么时候用 ★
 *   报销管理页点「报销」时：
 *     · 实报 < 原支出 → 差额是「报销坏账」（expense，我的损失）
 *     · 实报 > 原支出 → 差额是「报销盈余」（income，多拿到的）
 *   另外还会记一笔「报销到账」（income，金额 = 实报额）进报销账户 ——
 *   钱确实到账了，账户余额必须对得上；这笔同样不计收支
 *   （真正的损益已经由坏账/盈余表达，再到账一次会重复计算）。
 *
 * ★ 三个都是 hidden？不是 ★
 *   用户要求「所有系统分类都能手动记账 / AI 记账」，
 *   但这三个是**系统自动生成**的报销口径，手动记会把账搅乱；
 *   所以它们在 FIXED_CHILD_NAMES 里锁死，且从 v21 起
 *   由 `isReimburseInternalCategory()` 在记账面板与 AI 侧排除。
 */
export const REIMBURSE_CATEGORY_NAMES = {
  /** 报销到账：收入，实报金额进报销账户（不计收支） */
  income: { name: '报销到账', type: 'income' },
  /** 报销坏账：支出，实报少于垫付的差额（计入收支） */
  badDebt: { name: '报销坏账', type: 'expense' },
  /** 报销盈余：收入，实报多于垫付的差额（计入收支） */
  surplus: { name: '报销盈余', type: 'income' }
}

export const LOAN_SETTLE_CATEGORY_NAMES = {
  /** 借出坏账：支出一笔，冲掉收不回来的那部分（我的损失） */
  badDebt: { name: '借出坏账', type: 'expense' },
  /** 借出利息：收入一笔，多还出来的那部分（我的收益） */
  interest: { name: '借出利息', type: 'income' },

  /*
   * ★ 借入侧的两个对称分类 ★
   *   借入管理页的「手动结清」也按差额自动生成，方向和借出侧相反：
   *     · 余额 > 0（我还欠对方）→ 这笔债不用还了 → 收入「借入未还」
   *     · 余额 < 0（我还多了）  → 多付的是利息     → 支出「借入利息」
   *   类型跟着「对用户的经济意义」走，见 SYSTEM_PRESET_CHILDREN 的注释。
   */
  /** 借入未还：收入一笔，对方把剩下的免了 */
  borrowWaived: { name: '借入未还', type: 'income' },
  /** 借入利息：支出一笔，我还多了的那部分 */
  borrowInterest: { name: '借入利息', type: 'expense' }
}

/**
 * 结算差额分类 —— 只计收支、不计账户余额，并且在所有流水列表里隐藏。
 *
 * ★ 为什么需要单独一份名单 ★
 *   这六类流水是报销 / 借入借出「结清」时自动算出来的差额：
 *     报销坏账 / 报销盈余
 *     借出坏账 / 借出利息
 *     借入未还 / 借入利息
 *   它们代表真实损益，必须进统计；但**不对应任何真实现金流动** ——
 *   本金、到账、收回、归还那几笔已经把现金记过了。
 *   如果再把差额当普通收支扣一次余额，账户余额会重复计算。
 *
 * ★ 为什么不能直接用 INTERNAL_ONLY_CATEGORY_NAMES ★
 *   那个名单里还有「报销到账」，它是实打实的现金流入，
 *   必须继续显示、继续影响余额，不能一起排除。
 */
export const SETTLEMENT_ADJUSTMENT_CATEGORY_NAMES = [
  LOAN_SETTLE_CATEGORY_NAMES.badDebt.name,
  LOAN_SETTLE_CATEGORY_NAMES.interest.name,
  LOAN_SETTLE_CATEGORY_NAMES.borrowWaived.name,
  LOAN_SETTLE_CATEGORY_NAMES.borrowInterest.name,
  REIMBURSE_CATEGORY_NAMES.badDebt.name,
  REIMBURSE_CATEGORY_NAMES.surplus.name
]

/**
 * 默认分类表（v5 起）
 *
 * ★ 为什么定义在 schema.js 而不是 api/category.js ★
 *   两处都要用这份结构：
 *     - api/category.js 的 seedDefaultCategories()（全新安装时写）
 *     - api/db/index.js 的迁移 v5（老设备重建时写）
 *   而 api/category.js 依赖 api/db/index.js，反过来 import 就成环了。
 *   schema.js 不依赖任何模块，是唯一能放「两边共用」的地方 ——
 *   和 RECONCILE_CATEGORIES 一样的思路。
 *
 * ★ icon 字段（v24 起）★
 *   库里存 **Unicode emoji 码点**（如 `1F35C`），
 *   显示时按码点拼当前样式（系统/Noto/Twemoji/OpenMoji）的图片地址（utils/emoji.js）。
 *   v24 迁移会把老库的语义 key（food / car…）改写过去；
 *   下面默认表仍写语义 key，由 api/category.js 写入时统一转换
 *   （这样默认表保持可读，老测试 / 老备份 / 迁移都能按名字维护）。
 *   旧 key -> 码点的映射见 utils/emojiLegacy.js。
 *
 * ★ 结构是一级 + 二级 ★
 *   一级是「统计口径」（餐饮食品、交通出行…），二级是用户真正记的那一项
 *   （日常三餐、奶茶饮料、零食小吃…）。
 *
 * ★ 二级分类有自己的图标（v6 起）★
 *   以前二级分类直接继承父级的 icon，用户没法给「日常三餐」单独配图标。
 *   现在 children 里每一项都是 { name, icon } 对象：
 *     - icon   独立图标
 *     - color  省略时继承父级颜色
 *   写成对象而不是纯字符串，是为了给以后「二级也自定义颜色」留口子；
 *   读取时统一用 childIcon() / childColor() 两个 helper 兜住两种写法。
 */
export const DEFAULT_EXPENSE_CATEGORIES = [
  {
    name: '餐饮食品', icon: 'food', color: '#FF976A',
    children: [
      { name: '日常三餐', icon: 'food' },
      { name: '奶茶饮料', icon: 'coffee' },
      { name: '超市零售', icon: 'shop' },
      { name: '水果蔬菜', icon: 'snack' },
      { name: '零食小吃', icon: 'snack' }
    ]
  },
  {
    name: '交通出行', icon: 'car', color: '#1989FA',
    children: [
      { name: '公共交通', icon: 'carfare' },
      { name: '长途交通', icon: 'travel' },
      { name: '加油充电', icon: 'fuel' },
      { name: '打车租车', icon: 'car' },
      { name: '停车过路', icon: 'car' },
      { name: '洗车维保', icon: 'car' },
      { name: '罚款违章', icon: 'tax' }
    ]
  },
  {
    name: '居住住房', icon: 'home', color: '#7D5FFF',
    children: [
      { name: '房租房贷', icon: 'rent' },
      { name: '水费电费', icon: 'water' },
      { name: '通讯宽带', icon: 'net' },
      { name: '家政维修', icon: 'home' },
      { name: '燃气取暖', icon: 'water' },
      { name: '洗衣洗澡', icon: 'water' }
    ]
  },
  {
    name: '购物消费', icon: 'shop', color: '#EE0A24',
    children: [
      { name: '家居日用', icon: 'daily' },
      { name: '服饰鞋包', icon: 'clothes' },
      { name: '数码电器', icon: 'digital' },
      { name: '美妆个护', icon: 'beauty' }
    ]
  },
  {
    name: '医疗健康', icon: 'medical', color: '#FF8F1F',
    children: [
      { name: '买药看病', icon: 'medical' },
      { name: '运动健身', icon: 'fitness' },
      { name: '健康保健', icon: 'socialsec' },
      { name: '医保社保', icon: 'socialsec' }
    ]
  },
  {
    name: '社交娱乐', icon: 'game', color: '#07C160',
    children: [
      { name: '度假旅游', icon: 'travel' },
      { name: '休闲玩乐', icon: 'game' },
      { name: '休闲娱乐', icon: 'social' }
    ]
  },
  {
    name: '学校学习', icon: 'book', color: '#0A8F4A',
    children: [
      { name: '学费学杂费', icon: 'tuition' },
      { name: '书籍文具', icon: 'book' },
      { name: '培训考证', icon: 'stationery' },
      { name: '人工智能', icon: 'book' }
    ]
  },
  {
    name: '人情往来', icon: 'gift', color: '#FF6B9D',
    children: [
      { name: '随份子', icon: 'party' },
      { name: '红包', icon: 'redpacket' },
      { name: '送礼', icon: 'gift' }
    ]
  },
  {
    name: '其他支出', icon: 'more', color: '#969799',
    children: [
      { name: '宠物开销', icon: 'pet' },
      { name: '快递邮费', icon: 'shop' },
      { name: '意外损失', icon: 'insurance' },
      { name: '公益捐款', icon: 'gift' },
      { name: '其他支出', icon: 'more' }
    ]
  }
]

export const DEFAULT_INCOME_CATEGORIES = [
  { name: '工资',     icon: 'money',  color: '#07C160', children: [] },
  {
    name: '奖金补贴', icon: 'bonus',  color: '#FF8F1F',
    children: [
      { name: '年终/季度奖', icon: 'bonus' },
      { name: '项目奖金', icon: 'bonus' },
      { name: '常规补贴', icon: 'money' },
      { name: '奖学金', icon: 'money' }
    ]
  },
  { name: '副业劳务', icon: 'work',   color: '#7D5FFF', children: [] },
  { name: '租金收入', icon: 'rent',   color: '#1989FA', children: [] },
  { name: '投资收益', icon: 'chart',  color: '#0A8F4A', children: [] },
  { name: '红包礼金', icon: 'gift',   color: '#FF6B9D', children: [] },
  {
    name: '二手出售', icon: 'more',   color: '#EE0A24',
    children: [
      { name: '数码家电', icon: 'digital' },
      { name: '闲置衣物', icon: 'clothes' }
    ]
  },
  {
    name: '退款返还', icon: 'refund', color: '#26A69A',
    children: [
      { name: '购物退款', icon: 'refund' },
      { name: '退税', icon: 'tax' },
      { name: '押金返还', icon: 'refund' }
    ]
  },
  { name: '父母补贴', icon: 'money',  color: '#FFD60A', children: [] }
]

/**
 * 取二级分类的图标
 *
 * 兼容两种写法：
 *   { name: '日常三餐', icon: 'food' }   -> 'food'
 *   '日常三餐'（旧写法，继承父级）       -> parentIcon
 *
 * @param {object|string} child 二级分类定义
 * @param {string} parentIcon 父级图标（兜底）
 * @returns {string}
 */
export function childIcon(child, parentIcon) {
  if (child && typeof child === 'object') {
    return child.icon || parentIcon
  }
  return parentIcon
}

/**
 * 取二级分类的颜色
 *
 * 二级默认继承父级颜色；以后要做「二级自定义颜色」时，
 * 只要在 child 上写 color 就会自动生效。
 *
 * @param {object|string} child 二级分类定义
 * @param {string} parentColor 父级颜色（兜底）
 * @returns {string}
 */
export function childColor(child, parentColor) {
  if (child && typeof child === 'object' && child.color) {
    return child.color
  }
  return parentColor
}

/**
 * 分类别名 —— 速记解析用
 *
 * ★ 键名要和上面的一级分类名对齐 ★
 *   一级分类改名后，这里的键也要跟着改，否则速记的别名就失配了。
 */
export const DEFAULT_ALIAS = {
  餐饮食品: ['吃', '吃饭', '外卖', '午饭', '晚饭', '早餐', '奶茶', '咖啡', '下馆子', '喝', '饭', '零食', '超市'],
  交通出行: ['打车', '地铁', '公交', '加油', '停车', '高铁', '飞机', '滴滴', '车费', '火车'],
  居住住房: ['房租', '房贷', '物业', '燃气', '宽带', '交租', '水费', '电费', '话费', '网费'],
  购物消费: ['买', '淘宝', '京东', '拼多多', '购物', '日用品', '服饰', '数码'],
  医疗健康: ['药', '挂号', '看病', '体检', '健身', '医保', '社保'],
  社交娱乐: ['电影', '游戏', '会员', '续费', '旅游', '唱歌', '团建', '聚会'],
  学校学习: ['书', '课程', '培训', '考试', '学费', '文具', '资料'],
  人情往来: ['红包', '礼物', '请客', '份子', '随份子', '送礼'],
  其他支出: ['其他', '杂项', '别的'],
  工资: ['工资', '发工资', '月薪', '薪水', '底薪'],
  奖金补贴: ['奖金', '年终奖', '补贴', '津贴', '加班费'],
  副业劳务: ['稿费', '项目款', '外快', '兼职', '劳务'],
  租金收入: ['房租收入', '租金', '出租'],
  投资收益: ['利息', '分红', '收益', '基金', '股票'],
  红包礼金: ['收到红包', '礼金', '压岁钱'],
  二手出售: ['二手', '卖掉', '闲鱼', '转卖'],
  退款返还: ['报销', '退款', '返还', '退钱'],
  父母补贴: ['爸妈', '父母', '家里给', '家用']
}

export const SCHEMA_V1 = [
  // ---------------------------------------------------------------- 账户
  `CREATE TABLE IF NOT EXISTS account (
    id                    TEXT PRIMARY KEY,
    name                  TEXT    NOT NULL,
    type                  TEXT    NOT NULL DEFAULT 'cash',
    icon                  TEXT,
    color                 TEXT,
    initial_balance_cents INTEGER NOT NULL DEFAULT 0,
    balance_cents         INTEGER NOT NULL DEFAULT 0,
    include_in_total      INTEGER NOT NULL DEFAULT 1,
    -- ★ 以下四列是历史遗留，业务上已不再使用 ★
    --   信用卡的「额度 / 账单日 / 还款日 / 卡号后四位」已经整套从账户体系删除
    --   （用户需求），新建账户一律写 NULL，页面也不再读。
    --   列**故意保留**：SQLite 删列要重建表，风险远大于收益，
    --   而且老账户的历史值留着比抹掉好（用户想查也查得到，只是没有界面）。
    --   将来真要清理，另开一次带备份的迁移，别顺手在这里删。
    credit_limit_cents    INTEGER,
    bill_day              INTEGER,
    repay_day             INTEGER,
    card_tail             TEXT,
    sort                  INTEGER NOT NULL DEFAULT 0,
    archived              INTEGER NOT NULL DEFAULT 0,
    created_at            INTEGER NOT NULL,
    updated_at            INTEGER NOT NULL,
    deleted_at            INTEGER
  )`,

  // ------------------------------------------------------- 账户每日快照
  `CREATE TABLE IF NOT EXISTS account_snapshot (
    id            TEXT PRIMARY KEY,
    account_id    TEXT    NOT NULL,
    day           TEXT    NOT NULL,
    balance_cents INTEGER NOT NULL,
    created_at    INTEGER NOT NULL,
    UNIQUE (account_id, day)
  )`,

  // ---------------------------------------------------------------- 分类
  `CREATE TABLE IF NOT EXISTS category (
    id         TEXT PRIMARY KEY,
    parent_id  TEXT,
    name       TEXT    NOT NULL,
    type       TEXT    NOT NULL,
    icon       TEXT,
    color      TEXT,
    sort       INTEGER NOT NULL DEFAULT 0,
    hidden     INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  )`,

  // ------------------------------------------------------ 标签（= 项目）
  `CREATE TABLE IF NOT EXISTS tag (
    id         TEXT PRIMARY KEY,
    name       TEXT    NOT NULL,
    color      TEXT,
    sort       INTEGER NOT NULL DEFAULT 0,
    archived   INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  )`,

  // ---------------------------------------------------------------- 交易
  `CREATE TABLE IF NOT EXISTS txn (
    id            TEXT PRIMARY KEY,
    type          TEXT    NOT NULL,
    amount_cents  INTEGER NOT NULL,
    account_id    TEXT    NOT NULL,
    to_account_id TEXT,
    category_id   TEXT,
    note          TEXT,
    occurred_at   INTEGER NOT NULL,
    occurred_day  TEXT    NOT NULL,
    month_key     TEXT    NOT NULL,
    year_key      TEXT    NOT NULL,
    tz_offset     INTEGER NOT NULL DEFAULT 480,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    deleted_at    INTEGER,
    exclude_from_budget INTEGER NOT NULL DEFAULT 0,
    /*
     * ★ 不计入收支（v19）★
     *   借入 / 借出 / 借款归还 / 借款收回这四类是**资金往来**，不是消费：
     *   借给姐姐 500 块，我的总支出并没有多 500；
     *   姐姐还我 500，也不是我赚了 500。
     *   把它们算进收支会把「这个月花了多少 / 赚了多少」彻底带偏，
     *   所以这四类默认打上 1，统计时排除。
     *
     *   与 exclude_from_budget 分开两个字段的理由：
     *     预算只要排除「支出」，收支要排「收入 + 支出」，
     *     两者的语义边界不一样（一笔借款既不该占预算也不该算收支，
     *     但一笔境外购物可能不该占预算、却要算收支）。
     *   默认 0 = 老数据全部照老口径计算，升级后历史统计一分不变。
     */
    exclude_from_stats INTEGER NOT NULL DEFAULT 0,
    via_combo_id  TEXT,
    /*
     * ★ 报销状态（v21）★
     *   0 = 不报销（默认，行为与老版本完全一致）
     *   1 = 待报销 —— 这笔支出还没拿到钱，
     *       既不计入收支、也不占预算（两个 exclude 标记都会被置 1），
     *       等公司打钱回来才算完。
     *   2 = 已报销 —— 钱已经到账，报销管理页把它归到「已报销」。
     *
     * ★ 为什么不复用 exclude_from_stats 表达「待报销」★
     *   两个标记只能表达「排不排除」，表达不了「为什么排除、后续还要做什么」。
     *   报销是一个有生命周期（待报销 → 已报销）的状态，必须单独一列。
     *   而 exclude_* 仍然是实际生效的统计开关 —— 待报销时两者同时为 1，
     *   统计层一行都不用改，这是刻意的。
     */
    reimburse_status INTEGER NOT NULL DEFAULT 0,
    /** 报销日期 YYYY-MM-DD（仅 reimburse_status=2 有值，用于「按报销日期分组」） */
    reimburse_day TEXT,
    /** 实际报销到账金额（分，仅 status=2）；与原支出金额的差额就是坏账/盈余 */
    reimburse_amount_cents INTEGER,
    /** 报销到账账户（仅 status=2）；钱打回了哪张卡 */
    reimburse_account_id TEXT,
    /*
     * ★ 报销单（v23）★
     *   「这一次报销」是哪一张单。一次报销（右滑单笔 / 多选批量）写一张单：
     *     reimburse_batch 表存单头（原支出合计 / 实报金额 / 笔数 / 日期 / 到账账户），
     *     单里的每一笔流水 —— 被报销的原始支出，以及自动生成的
     *     报销到账 / 报销坏账 / 报销盈余 —— 都用 batch_id 挂到这张单上。
     *
     * ★ 为什么只加一列就够，不用把单头字段搬走 ★
     *   下面那三个 reimburse_day / _amount_cents / _account_id 是「单头的冗余快照」，
     *   留着它们，v23 之前的老代码（以及老备份）读到的信息一点不少；
     *   同时旧数据没有 batch_id 也照样能按这三列兜底展示。
     *   删列要重建表（SQLite 老内核不支持 DROP COLUMN），风险远大于收益。
     *
     * ★ NULL = 老数据（v23 之前报销的）★
     *   迁移不回填，见 api/db/index.js 里 v23 的注释。
     */
    batch_id TEXT,
    /*
     * ★ 交易发生后的账户余额（v26）★
     *   流水行右下角那行小灰字用它，而不是去读 account.balance_cents：
     *   直接改账户余额（不生成对账流水）时，历史流水的余额不应该跟着变，
     *   只有之后新记的流水才反映新余额。
     *   写入时机：createTransaction / updateTransaction 在余额重算之后回填。
     *   NULL = 老数据（v26 之前），迁移会按账户逐笔回填。
     */
    balance_after_cents INTEGER,
    /*
     * 转账行的「转入账户余额」（v26）
     *   同一个转账行要能同时显示转出方和转入方两条余额：
     *     转出方 = balance_after_cents（account_id 那一侧）
     *     转入方 = to_balance_after_cents（to_account_id 那一侧）
     *   非转账行这一列为 NULL。
     */
    to_balance_after_cents INTEGER
  )`,

  // ------------------------------------------------------------ 交易-标签
  `CREATE TABLE IF NOT EXISTS txn_tag (
    txn_id TEXT NOT NULL,
    tag_id TEXT NOT NULL,
    PRIMARY KEY (txn_id, tag_id)
  )`,

  // ---------------------------------------------------------------- 预算
  /*
   * budget —— 月预算与子预算（v18 起）
   *
   * ★ 两级结构 ★
   *   scope='total'    月预算：每月总支出上限，全局只有一条
   *   scope='category' 子预算：从月预算里分出来的额度，可以设多条
   *
   * ★ name ★
   *   子预算的名字可以由用户自己起（「吃饭+交通」「周末开销」），
   *   不填时统计层按它挂的类别自动拼一个（见 api/stats.js 的 budgetDisplayName）。
   *   月预算这条 name 恒为 NULL —— 它的名字是固定的「月预算」。
   *
   * ★ category_id ★
   *   v18 起只是「第一个类别」的冗余列，真正挂哪些类别看 budget_category 表。
   *   保留它是为了让老版本 App 读新库时仍能显示一个类别，不至于整条预算不可用。
   *
   * ★ rollover（已废弃，仅为老库保留列）★
   *   v18 时用来存「未用完的额度结转到下一月」的开关。
   *   用户后来要求删掉结转功能，现在已没有任何代码读写它。
   *   ★ 为什么不删列、不加迁移 ★
   *     列还在表上对现有用户零影响；
   *   而删列需要重建表（SQLite 不支持 DROP COLUMN 的老版本），
   *     一旦出错就是账本数据丢失 —— 为一个没人用的列冒这个险不值得。
   */
  `CREATE TABLE IF NOT EXISTS budget (
    id           TEXT PRIMARY KEY,
    scope        TEXT    NOT NULL,
    category_id  TEXT,
    name         TEXT,
    period       TEXT    NOT NULL DEFAULT 'month',
    amount_cents INTEGER NOT NULL,
    start_month  TEXT    NOT NULL,
    rollover     INTEGER NOT NULL DEFAULT 0,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
  )`,

  /*
   * budget_category —— 子预算挂的类别（v18）
   *
   * ★ 为什么需要这张关联表 ★
   *   v17 之前一条子预算只能挂一个类别（budget.category_id 单列），
   *   用户要求「同一个子预算可以选择多个类别」，
   *   单列装不下，只能拆成关联表。
   *
   * ★ 一个类别只能属于一条子预算 ★
   *   否则同一笔支出会被两条子预算各算一次。
   *   主键 (budget_id, category_id) 保证「一条预算里不重复」，
   *   「跨预算不重复」由 api/budget.js 保存时清掉旧关联来保证。
   */
  `CREATE TABLE IF NOT EXISTS budget_category (
    budget_id   TEXT NOT NULL,
    category_id TEXT NOT NULL,
    PRIMARY KEY (budget_id, category_id)
  )`,

  // ------------------------------------------------------------ 设置 KV
  `CREATE TABLE IF NOT EXISTS setting (
    key   TEXT PRIMARY KEY,
    value TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS app_meta (
    key   TEXT PRIMARY KEY,
    value TEXT
  )`,

  /**
   * 组合账户的成员表（v11）
   *
   * 组合账户（account.type = 'combo'）不是真实账户：
   * 它不持有余额、不计入总资产，记账时按 sort 顺序解析成下面某一个真实账户。
   * 所以这张表只描述「由哪些真实账户、按什么顺序组成」。
   *
   * ★ sort 是关键 ★
   *   扣款顺序完全由它决定；上下箭头调序就是在改这个字段。
   *   同 sort 时用 member_id 兜底排序，保证结果稳定可复现。
   */
  `CREATE TABLE IF NOT EXISTS account_combo_member (
    combo_id  TEXT    NOT NULL,
    member_id TEXT    NOT NULL,
    sort      INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (combo_id, member_id)
  )`,

  /*
   * 汇率历史（v17）—— 外币记账的配套表
   *
   * 为什么按 (day, currency) 存快照：
   *   · 周期补记要用「发生日当天」的汇率，一天一价即可（记账对汇率
   *     精度的要求远低于外汇交易，日级快照完全够用）
   *   · 拉到就落表复用，同一天同一币种绝不重复请求
   *   · 离线/接口全挂时，表里最近一次的汇率就是兜底
   *
   * rate 的口径：1 单位外币 = rate 人民币元（例如 USD -> 7.24）。
   * source 记录数据来自哪个接口，排查汇率异常时用。
   */
  `CREATE TABLE IF NOT EXISTS exchange_rate (
    day        TEXT    NOT NULL,
    currency   TEXT    NOT NULL,
    rate       REAL    NOT NULL,
    source     TEXT    NOT NULL,
    fetched_at INTEGER NOT NULL,
    PRIMARY KEY (day, currency)
  )`
]

/**
 * 索引。
 * 注意：partial index（带 WHERE 子句）需要 SQLite 3.8+，
 * 而 plus.sqlite 在不同 Android 版本下内核版本不一致，
 * 因此这里全部使用普通索引，不做部分索引，避免建表静默失败。
 */
export const INDEXES_V1 = [
  `CREATE INDEX IF NOT EXISTS idx_txn_month_type ON txn(month_key, type)`,
  `CREATE INDEX IF NOT EXISTS idx_txn_acc_time   ON txn(account_id, occurred_at)`,
  `CREATE INDEX IF NOT EXISTS idx_txn_cat_month  ON txn(category_id, month_key)`,
  `CREATE INDEX IF NOT EXISTS idx_txn_day        ON txn(occurred_day)`,
  `CREATE INDEX IF NOT EXISTS idx_txn_time       ON txn(occurred_at)`,
  `CREATE INDEX IF NOT EXISTS idx_snap_acc_day   ON account_snapshot(account_id, day)`,
  `CREATE INDEX IF NOT EXISTS idx_snap_day       ON account_snapshot(day)`,
  `CREATE INDEX IF NOT EXISTS idx_cat_parent     ON category(parent_id, sort)`,
  `CREATE INDEX IF NOT EXISTS idx_budget_scope   ON budget(scope, start_month)`,
  `CREATE INDEX IF NOT EXISTS idx_txn_tag_tag    ON txn_tag(tag_id)`,
  `CREATE INDEX IF NOT EXISTS idx_combo_member   ON account_combo_member(combo_id, sort)`,
  `CREATE INDEX IF NOT EXISTS idx_budget_cat_cat ON budget_category(category_id)`
]
