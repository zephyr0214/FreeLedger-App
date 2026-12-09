/**
 * 设置读写 —— 全部存 setting 表（KV），值序列化为 JSON
 *
 * 为什么不用 uni.setStorageSync：
 *   备份时要求"设置也一起存"，存 SQLite 可以一次 SELECT 全带走，
 *   并且和账户/交易在同一个事务里保持一致。
 */

import { query, execute, transaction } from './db/index.js'

export const DEFAULT_SETTINGS = {
  // 个人信息
  nickname: '',
  avatar: '',
  signature: '',

  // 记账
  defaultAccountId: '',
  /*
   * ★ currencySymbol（个人信息页的「货币符号」）已删除 ★
   *   本位币就是人民币，符号恒为 ¥（utils/currency.js 的 BASE_SYMBOL），
   *   让用户改它只会让金额显示和实际币种对不上（改成 $ 也还是人民币）。
   *   老用户库里可能还残留一个 currencySymbol 行 —— 无任何代码读它，
   *   属于历史遗留的死数据，不值得为它发一条 DB 迁移。
   */
  firstRunDone: false,

  /**
   * 悬浮「+」按钮的行为
   *   quickAddHoldAction 长按触发什么：ai | manual | none
   *   quickAddTapAction  短按触发什么：ai | manual | none
   *
   * 默认值 = 改动前的行为（长按打开手动记账面板、短按打开 AI 速记），
   * 这样老用户升级后行为不变。
   */
  quickAddHoldAction: 'manual',
  quickAddTapAction: 'ai',

  // 外观
  themeMode: 'system',        // system | light | dark
  themePreset: 'blue',        // 预设 key | custom
  themeCustomColor: '#1989FA', // themePreset === 'custom' 时使用

  /**
   * 分类图标样式
   *   noto | twemoji | openmoji | fluent | fluent3d
   * 五种样式都按需联网加载。
   */
  emojiStyle: 'fluent',

  /**
   * 交易流水左侧图标
   *   txnIconSize      xs | s | m | l | xl（极小…极大，默认中）
   *   txnIconShowBg    是否显示分类浅色方底（默认开）
   *   txnIconBgRound   背景形状 0..4（方形 → 圆形，默认大圆）
   */
  txnIconSize: 'm',
  txnIconShowBg: true,
  txnIconBgRound: 3,

  // AI —— 公共配置（两端共用：接口地址 / Key / 模型 / 超时）
  ai: {
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: '',
    model: 'deepseek-flash',
    /*
     * 超时默认 30 秒。
     *
     * ★ 为什么从 20 改成 30 ★
     *   深度思考模式下模型要先推演再回答，
     *   响应可能要十几秒甚至几十秒 —— 20 秒太紧，
     *   很容易出现「AI 请求超时」，用户还以为是自己网络不好。
     */
    timeoutMs: 30000
  },

  /*
   * ★ 「AI 记账（速记解析）专属设置」settings.aiParse 已删除 ★
   *   它只有一个 enabled 开关，服务的是早已下线的「速记 AI 兜底」
   *   两段式方案（规则解析失败后再走 AI）—— 后来速记直接走 aiParse.js
   *   （它本来就调模型），这个开关变得零消费点、零 UI，
   *   2026-11 随大扫除移除。
   *
   *   「记账要稳定 / 对话要发散所以分开配置」的取舍说明
   *   移到了上面 ai 与下面 aiChat 的注释里。
   *
   *   老用户库里可能还残留一个 aiParse 行（历史遗留的死数据），
   *   无任何代码读它，不值得为它发一条迁移。
   */

  /**
   * AI 对话专属设置
   *
   * · temperature    对话用的采样随机性（固定 0.6，不再给用户滑块）
   * · deepThinking   深度思考开关
   * · maxTokens      单次回答的 token 上限（比记账宽松，回答更完整）
   * · showCharts     是否允许 AI 附图表
   * · timeoutMs      回答超时（比通用超时长 —— 见下面的说明）
   *
   * ★ 为什么对话要单独一个更长的超时 ★
   *   「AI 记账」只是抽一段 JSON，响应通常 1~3 秒；
   *   而「AI 对话」开了深度思考、要生成完整分析，
   *   正常就要 30~90 秒。用同一个超时值的话，
   *   记账那边太宽松（卡住时干等），对话这边太紧（必然超时）。
   *
   * ★ 为什么 maxTokens 默认是 8000 ★
   *   ★ max_tokens 同时限制了「思考」和「正文」★
   *     推理模型（deepseek-reasoner 这类）的推理过程本身就要吃掉
   *     几千 token —— 预算给小了，模型「想」完就没额度写正文了，
   *     结果是 content 全空、finish_reason=length，
   *     用户看到「AI 返回内容为空：模型输出被 max_tokens 截断」。
   *
   *     2000 对普通模型够用，但对开着深度思考的推理模型远远不够。
   *     8000 能容纳「一段推理 + 一份完整分析」。
   */
  aiChat: {
    temperature: 0.6,
    deepThinking: false,
    maxTokens: 8000,
    showCharts: true,
    timeoutMs: 120000
  },

  /**
   * 统计页「组件管理」—— 面板顺序与显隐
   *
   * ★ 结构 ★
   *   order   面板 key 的全量顺序（含被隐藏的，隐藏项也占位，勾回来不会跳位置）
   *   hidden  被取消勾选的 key 数组
   *
   * ★ 为什么默认 order 是空数组、不写死 7 个 key ★
   *   「空 = 用代码里的默认顺序」。
   *   面板清单唯一来源是 utils/statsPanels.js 的 DEFAULT_PANEL_ORDER ——
   *   以后加面板不用发 DB 迁移去改老用户库里的 order，
   *   normalizeStatsPanels() 会自动把缺的 key 补在尾部。
   *   反过来若这里写死 7 个 key，新增面板时老用户的 order 里就没有它。
   */
  statsPanels: { order: [], hidden: [] },

  /**
   * 恩格尔系数「算食品」的一级支出分类 id 数组
   *
   * ★ 语义变了：从 AI 判定的缓存 → 用户手选 ★
   *   旧版本这个键存的是 AI 判定的结果（缓存），本轮用户明确要求
   *   「复用多选分类弹层让用户自己选」，所以它现在是**用户配置**，不再是缓存：
   *   没有任何代码会去覆盖它，也不会因为分类改名而失效重算。
   *   键名保持不变（engelFoodCategories）是为了老用户的判定结果还能直接用，
   *   升级后至少不是空的 —— 用户想改再去组件管理页勾。
   */
  engelFoodCategories: [],

  /**
   * 首页概览卡里的子预算是否折叠
   *
   * ★ 为什么存这里 ★
   *   用户要求「记住展开和折叠的状态」。
   *   放 setting 表的好处：下次冷启动、甚至备份导入到新机后也还是你选的那个状态。
   *   默认 false（展开）：刚装 App 的人不应先看到一个收起来的区块。
   */
  subBudgetsCollapsed: false,

  // 数据
  autoBackup: true,
  lastBackupAt: 0,

  /**
   * 结算差额流水不计余额的一次性修复标记
   *
   * ★ 为什么需要它 ★
   *   报销坏账/盈余、借出坏账/利息、借入未还/利息这六类过去被当成
   *   普通收支扣过账户余额，历史余额里多算了一遍差额。
   *   现在余额公式排除了这六类，但 account.balance_cents 是缓存，
   *   必须重算一次才会修正。App 启动时看到 false 就 recalcAllBalances()
   *   并置 true，之后不再重复跑。
   */
  settlementBalanceFixed: false
}

/**
 * 悬浮「+」按钮的触发方式
 *
 * ai     → 打开 AI 速记（QuickAddBar）
 * manual → 打开传统手动记账面板（TxnPanel）
 * none   → 不响应
 */
export const QUICK_ADD_ACTIONS = [
  { key: 'ai', name: 'AI 速记' },
  { key: 'manual', name: '手动记账' },
  { key: 'none', name: '不响应' }
]

/** 合法的触发方式 */
const QUICK_ADD_ACTION_KEYS = QUICK_ADD_ACTIONS.map((a) => a.key)

/**
 * 把存进库的触发方式归一化
 *
 * 库里存的是字符串，值可能来自旧版本或手工改库，
 * 这里统一兜底成合法值（非法的一律回落到 'ai'）。
 *
 * @param {any} raw
 * @param {string} fallback 非法时的默认值
 * @returns {string} ai | manual | none
 */
export function normalizeQuickAddAction(raw, fallback = 'ai') {
  const v = String(raw || '').trim()
  if (QUICK_ADD_ACTION_KEYS.includes(v)) return v
  return QUICK_ADD_ACTION_KEYS.includes(fallback) ? fallback : 'ai'
}

const CACHE = {}

/**
 * ★ 旧版 AI 设置的迁移 ★
 *
 * 旧版本只有 settings.ai 一个对象，里面带着 temperature / quickFallback。
 * 现在拆成了：
 *   settings.ai      公共（baseUrl / apiKey / model / timeoutMs）
 *   settings.aiChat  对话专属（temperature / deepThinking / maxTokens / showCharts）
 *
 * 迁移规则：
 *   1. ai.temperature → aiChat.temperature（老用户调过的值不丢）
 *      —— 只有当 aiChat 里还没有 temperature 时才搬，
 *         避免每次读设置都把新值覆盖回旧值。
 *   2. ai.quickFallback 是废弃字段（无任何调用方），直接丢掉。
 *   3. ai 里多余的键不写回去，保持结构干净。
 *
 * @param {object} settings getAllSettings 组装出来的对象
 * @returns {object} 同一个对象（原地改）
 */
function migrateAiSettings(settings, rawChat) {
  const ai = settings.ai || {}
  const legacyTemp = ai.temperature

  // 1. 旧的 temperature 搬到 aiChat
  //    ★ 要看「库里原样存的 aiChat」，不能用合并后的值 ★
  //      合并后 temperature 一定有默认值（0.6），
  //      那样就永远判定不了「老用户从没设过」，迁移也就永远不会发生。
  //    ★ 用 hasOwnProperty 判断「有没有这一项」★
  //      不能只判 rawTemp === undefined：
  //      万一用户显式存了 temperature: undefined，
  //      会被当成「没设过」而被旧值覆盖。
  const hasOwnTemp = !!(rawChat && typeof rawChat === 'object') &&
    Object.prototype.hasOwnProperty.call(rawChat, 'temperature')

  if (
    legacyTemp !== undefined &&
    legacyTemp !== null &&
    !hasOwnTemp
  ) {
    settings.aiChat = { ...settings.aiChat, temperature: Number(legacyTemp) }
  }

  // 2. ai 只保留公共字段
  const cleanAi = {}
  for (const k of ['baseUrl', 'apiKey', 'model', 'timeoutMs']) {
    if (ai[k] !== undefined) cleanAi[k] = ai[k]
  }
  settings.ai = { ...DEFAULT_SETTINGS.ai, ...cleanAi }

  return settings
}

/** 读全部设置（含默认值合并） */
export async function getAllSettings() {
  const rows = await query('SELECT key, value FROM setting')
  const out = { ...DEFAULT_SETTINGS }

  /*
   * ★ 记下「库里原样存了什么」★
   *   out 一开始就带上了 DEFAULT_SETTINGS，
   *   所以 out.aiChat.temperature 永远是 0.6 ——
   *   分不出「老用户没设过」和「老用户就想要 0.6」。
   *   迁移必须看**数据库里到底存没存这一条**，
   *   所以单独用 raw 记下原始值。
   */
  const raw = {}

  for (const row of rows) {
    try {
      out[row.key] = JSON.parse(row.value)
      raw[row.key] = out[row.key]
    } catch (e) {
      out[row.key] = row.value
      raw[row.key] = row.value
    }
    CACHE[row.key] = out[row.key]
  }

  // 对象型字段做浅合并，防止旧版本缺少新字段
  out.ai = { ...DEFAULT_SETTINGS.ai, ...(out.ai || {}) }
  out.aiChat = { ...DEFAULT_SETTINGS.aiChat, ...(out.aiChat || {}) }
  /*
   * ★ statsPanels 也必须是对象展开合并，不能直接覆盖 ★
   *   库里存的可能是 `{ order: [...] }`（未来版本少写了 hidden），
   *   也可能是一份手改/导入的脏值（null / 字符串 / 数组）。
   *   不合并的话：hidden 会变成 undefined，
   *   统计页 normalizeStatsPanels 虽然能兜住，但「默认值丢失」这种坑
   *   一旦出现在别的读取点就很难查 —— 和 aiChat 一样在这里统一兜。
   */
  out.statsPanels = mergeObjectSetting(out.statsPanels, DEFAULT_SETTINGS.statsPanels)
  // 旧版 ai.temperature 迁移到 aiChat.temperature
  migrateAiSettings(out, raw.aiChat)
  return out
}

/**
 * 对象型设置项的浅合并（库里存了半个对象时补上默认字段）
 *
 * ★ 只认「普通对象」★
 *   数组、null、字符串都算脏数据，一律回落到默认值。
 *   JSON 里数组也是 object，不单独排除的话 `{ ...[] }` 会安静地变成 {}，
 *   问题被吞掉、更难定位。
 *
 * @param {any} stored 库里存的值
 * @param {object} defaults 默认值对象
 * @returns {object} 合并后的新对象
 */
function mergeObjectSetting(stored, defaults) {
  const ok = stored && typeof stored === 'object' && !Array.isArray(stored)
  return ok ? { ...defaults, ...stored } : { ...defaults }
}

/** 读单项 */
export async function getSetting(key, fallback) {
  if (Object.prototype.hasOwnProperty.call(CACHE, key)) return CACHE[key]
  const rows = await query('SELECT value FROM setting WHERE key = ?', [key])
  if (rows.length === 0) return fallback !== undefined ? fallback : DEFAULT_SETTINGS[key]
  try {
    const v = JSON.parse(rows[0].value)
    CACHE[key] = v
    return v
  } catch (e) {
    return rows[0].value
  }
}

/** 写单项（先删后插，兼容旧 SQLite 内核的 upsert 语法差异） */
export async function setSetting(key, value) {
  const serialized = JSON.stringify(value === undefined ? null : value)
  await execute('DELETE FROM setting WHERE key = ?', [key])
  await execute('INSERT INTO setting (key, value) VALUES (?, ?)', [key, serialized])
  CACHE[key] = value
  return true
}

/**
 * 批量写的实际 SQL。
 *
 * ★ 不自己开事务 ★
 *   供「已经在事务里」的调用方使用（目前只有覆盖导入）。
 *   db 层不支持嵌套事务：导入事务里再调 setSettings() 会再 BEGIN 一次，
 *   轻则报「cannot start a transaction within a transaction」，
 *   重则死锁/提前提交。
 */
async function writeSettings(patch) {
  for (const [key, value] of Object.entries(patch)) {
    await execute('DELETE FROM setting WHERE key = ?', [key])
    await execute('INSERT INTO setting (key, value) VALUES (?, ?)', [
      key,
      JSON.stringify(value === undefined ? null : value)
    ])
    CACHE[key] = value
  }
  return true
}

/**
 * 批量写（自带事务）。
 * 注意：部分 SQLite 内核不支持 ON CONFLICT DO UPDATE，因此退化为先删后插。
 */
export async function setSettings(patch) {
  return transaction(() => writeSettings(patch))
}

/**
 * 批量写 —— 调用方已经开了事务时用这个，避免嵌套 BEGIN。
 *
 * 回滚时 CACHE 可能已经写入新值；导入失败后调用方必须 clearSettingsCache()。
 */
export async function setSettingsInTransaction(patch) {
  return writeSettings(patch)
}

/** 清缓存（导入后必须调用，否则读到旧值） */
export function clearSettingsCache() {
  Object.keys(CACHE).forEach((k) => delete CACHE[k])
}

/* ------------------------------------------------------------- app_meta */




