/**
 * AI 记账解析 —— 一条自然语言消息 → 多条结构化交易
 *
 * 设计要点：
 *   1. 让模型只输出 JSON 数组，不输出任何解释
 *   2. 拿到响应后做**严格校验**：字段类型、枚举值、金额范围、日期合法性
 *   3. 分类/账户按「名称 → id」映射；匹配不到的用默认值，并标记出来
 *   4. 任一字段不合法就丢弃该条并在 warnings 里说明，绝不让脏数据进库
 *   5. 不信任模型的任何输出 —— 模型可能返回 markdown、多个 JSON、空数组
 */

import { chat } from './ai.js'
import {
  SYSTEM_PRESET_GROUP_NAME,
  SYSTEM_PRESET_GROUP_NAMES,
  INTERNAL_ONLY_CATEGORY_NAMES
} from './db/schema.js'

/**
 * 这个分类是不是「只由系统写入」的内部口径
 *
 * ★ 为什么不从 api/reimburse.js import ★
 *   reimburse.js 会 import api/category.js → api/db/index.js，
 *   而 aiParse.js 又被 QuickAddBar 引入，链条一长在测试环境里
 *   很容易撞上循环依赖（表现为函数未定义）。清单本身放在
 *   schema.js（不依赖任何业务模块），这里只是一个本地判断。
 */
function isInternalOnlyCategory(name) {
  return INTERNAL_ONLY_CATEGORY_NAMES.includes(String(name || ''))
}
import { SUPPORTED_CURRENCIES } from '../utils/currency.js'

/* ------------------------------------------------------------------ 常量 */

const VALID_TYPES = ['expense', 'income', 'transfer']

/** 单笔金额上限：1 亿元（分），防止模型返回离谱数字 */
const MAX_AMOUNT_CENTS = 10000000000

/** 一次最多解析多少条，防止模型刷屏 */
const MAX_ITEMS = 20

/**
 * 币种白名单（拼进提示词用）
 *
 * ★ 为什么给模型一份显式清单 ★
 *   AI 只负责「这句话里提到的是哪种货币」这个判断，
 *   给清单能显著减少它把「日元」猜成「人民币」或编个不存在的币种。
 *   校验层还会再挡一次：不在白名单的币种一律退回 CNY。
 */
const CURRENCY_CODES = SUPPORTED_CURRENCIES.map((c) => `${c.code}（${c.name}）`).join('、')

/**
 * 币种常见别名 → ISO 代码。
 *
 * 模型可能输出「日元」「RMB」「YEN」这类非标准写法；
 * 只要能唯一映射就先归一，映射不到再拒绝（见 validateItem）。
 * 以前映射不到会静默按人民币记，2000 日元会变成 ¥2000。
 */
const CURRENCY_ALIASES = {
  CNY: 'CNY', RMB: 'CNY', '人民币': 'CNY', '元': 'CNY', '¥': 'CNY', '￥': 'CNY',
  USD: 'USD', '美元': 'USD', '美金': 'USD', 'US$': 'USD', $: 'USD',
  EUR: 'EUR', '欧元': 'EUR', '€': 'EUR',
  JPY: 'JPY', YEN: 'JPY', '日元': 'JPY', '日圆': 'JPY', '円': 'JPY',
  GBP: 'GBP', '英镑': 'GBP', '£': 'GBP',
  HKD: 'HKD', '港币': 'HKD', '港元': 'HKD', 'HK$': 'HKD',
  TWD: 'TWD', '新台币': 'TWD', '台币': 'TWD', 'NT$': 'TWD',
  KRW: 'KRW', '韩元': 'KRW', '₩': 'KRW',
  THB: 'THB', '泰铢': 'THB',
  SGD: 'SGD', '新加坡元': 'SGD', 'S$': 'SGD',
  MYR: 'MYR', '林吉特': 'MYR',
  AUD: 'AUD', '澳元': 'AUD', 'A$': 'AUD',
  CAD: 'CAD', '加元': 'CAD', 'C$': 'CAD',
  CHF: 'CHF', '瑞士法郎': 'CHF', '瑞郎': 'CHF',
  VND: 'VND', '越南盾': 'VND',
  RUB: 'RUB', '卢布': 'RUB', '₽': 'RUB',
  NZD: 'NZD', '新西兰元': 'NZD'
}

/** 这段文字是不是「借入借出」意图；独立出来方便单测和复用 */
const NON_LOAN_AFTER_HAI =
  '(?:房贷|车贷|信用卡|信用|花呗|白条|借呗|网商贷|贷款|账单|月供|房租|水电|话费|学费|利息|本金|尾款|分期|罚息|违约金)'

/** 一次解析最多自动重试几次（用户要求：最多 2 次） */
const MAX_PARSE_RETRIES = 2

/**
 * 判断一个 AI 请求错误是否值得自动重试（导出供单测）
 *
 * ★ 可重试 = 临时性故障，重试有可能成功 ★
 *   · status === 429   限流 / 额度用尽 —— 过一会儿就好
 *   · status >= 500    服务端临时错误
 *   · networkFail      连接根本没建立（DNS / 断网 / 连接被拒）
 *     （这三个标记由 api/ai.js 的 chat() 在 reject 时挂上）
 *
 * ★ 不可重试 = 重试注定得到同样的结果 ★
 *   · 超时        每次重试都要重新烧满整个超时预算，
 *                 3 次 × 30 秒 = 干等 90 秒，界面根本等不起
 *   · 4xx         Key 错(401) / 地址错(404) / 参数错(400) —— 重试一万次结果一样
 *   · 内容不可用  模型返回 200 但内容为空 / 截断 / JSON 抽不出来 ——
 *                 解析的 temperature 是 0，同样的输入会得到同样的输出
 *
 * @param {Error} e chat() 抛出的错误（可能带 status / isTimeout / networkFail 标记）
 * @returns {boolean}
 */
export function isRetryableAiError(e) {
  if (!e) return false
  if (e.status === 429) return true
  if (typeof e.status === 'number' && e.status >= 500) return true
  if (e.networkFail) return true
  return false
}

/* ------------------------------------------------------------ JSON 提取 */

/**
 * 从模型回复里提取 JSON 数组。
 * 模型常见的几种脏输出都要能处理：
 *   - ```json ... ``` 代码块
 *   - 前后带解释文字
 *   - 直接输出 {...} 单个对象而非数组
 */
export function extractJsonArray(reply) {
  if (typeof reply !== 'string') {
    throw new Error('AI 返回内容不是文本')
  }

  let text = reply.trim()

  // 去掉 markdown 代码块标记
  text = text.replace(/```(?:json)?\s*/gi, '').replace(/```/g, '').trim()

  // 优先找数组
  const arrStart = text.indexOf('[')
  const arrEnd = text.lastIndexOf(']')

  if (arrStart !== -1 && arrEnd !== -1 && arrEnd > arrStart) {
    const slice = text.slice(arrStart, arrEnd + 1)
    try {
      const parsed = JSON.parse(slice)
      if (Array.isArray(parsed)) return parsed
    } catch (e) {
      // 继续尝试对象
    }
  }

  // 退而求其次：单个对象 → 包成数组
  const objStart = text.indexOf('{')
  const objEnd = text.lastIndexOf('}')
  if (objStart !== -1 && objEnd !== -1 && objEnd > objStart) {
    const slice = text.slice(objStart, objEnd + 1)
    try {
      const parsed = JSON.parse(slice)
      if (parsed && typeof parsed === 'object') return [parsed]
    } catch (e) {
      throw new Error('AI 返回的 JSON 无法解析')
    }
  }

  throw new Error('AI 没有返回 JSON，请重试或换个说法')
}

/* -------------------------------------------------------------- 字段校验 */

/** 把模型给的金额（可能是字符串、带货币符号）转成分 —— 导出供单测 */
export function toCents(v) {
  if (v === null || v === undefined) return null

  let n
  if (typeof v === 'number') {
    n = v
  } else {
    const cleaned = String(v).replace(/[^\d.\-]/g, '')
    n = Number(cleaned)
  }

  if (!Number.isFinite(n)) return null

  // ★ 负数直接判无效 ★
  //   本项目约定金额恒为正，方向由 type（expense/income）决定。
  //   模型返回 -50 说明它误解了语义，若取绝对值就会把「退款」记成「支出」，
  //   宁可拒绝并提示用户重说，也不要猜。
  if (n <= 0) return null

  const cents = Math.round(n * 100)
  if (cents <= 0 || cents > MAX_AMOUNT_CENTS) return null
  return cents
}

/**
 * 把模型给的日期（可能是 dayOffset 数字、YYYY-MM-DD 字符串、"今天"）解析成本地 YYYY-MM-DD
 * 导出供单测
 * @param {*} v
 * @param {Date} baseDate
 */
export function toDayKey(v, baseDate) {
  const fmt = (d) => {
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    return `${y}-${m}-${day}`
  }

  if (v === null || v === undefined) return fmt(baseDate)

  // 数字：视为相对今天的天数偏移
  if (typeof v === 'number' && Number.isFinite(v)) {
    const d = new Date(baseDate)
    d.setDate(d.getDate() + Math.trunc(v))
    return fmt(d)
  }

  const s = String(v).trim()

  // 相对词
  const relMap = { 今天: 0, 昨天: -1, 前天: -2, 大前天: -3, 明天: 1 }
  if (relMap[s] !== undefined) {
    const d = new Date(baseDate)
    d.setDate(d.getDate() + relMap[s])
    return fmt(d)
  }

  // YYYY-MM-DD / YYYY/MM/DD
  const m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/)
  if (m) {
    const y = Number(m[1])
    const mo = Number(m[2])
    const day = Number(m[3])
    if (y >= 1970 && y <= 2100 && mo >= 1 && mo <= 12 && day >= 1 && day <= 31) {
      const d = new Date(y, mo - 1, day)
      // 防止 2 月 30 日这类溢出
      if (d.getMonth() === mo - 1 && d.getDate() === day) {
        return fmt(d)
      }
    }
  }

  // 纯数字字符串 → 当作偏移天数
  if (/^-?\d+$/.test(s)) {
    const d = new Date(baseDate)
    d.setDate(d.getDate() + Number(s))
    return fmt(d)
  }

  return fmt(baseDate)
}

/**
 * 解析模型给的时刻
 *
 * 模型可能给 "HH:mm"、"晚上8点"、"8:30" 这类。
 * 没给就返回 null（调用方按「此刻」处理）。
 *
 * @param {*} v
 * @returns {string|null} 'HH:mm'
 */
export function toTimeText(v) {
  if (v === null || v === undefined) return null
  const s = String(v).trim()
  if (!s) return null

  // 「晚上8点」「下午3点半」「8点」
  const cn = s.match(/^(早上|上午|中午|下午|傍晚|晚上|夜里|凌晨)?\s*(\d{1,2})\s*[点:：]\s*(半|\d{1,2})?\s*分?$/)
  if (cn) {
    let hh = Number(cn[2])
    // 「点半」= 30 分
    const mm = cn[3] === '半' ? 30 : (cn[3] !== undefined ? Number(cn[3]) : 0)
    const period = cn[1] || ''
    if (hh > 23 || mm > 59) return null
    // 12 点制转 24 小时制
    if (period === '下午' || period === '傍晚' || period === '晚上' || period === '夜里') {
      if (hh < 12) hh += 12
    } else if (period === '凌晨') {
      if (hh === 12) hh = 0
    } else if (period === '中午') {
      if (hh < 12) hh += 12
    }
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
  }

  // 「08:30」「8:30」
  const hm = s.match(/^(\d{1,2})\s*[:：]\s*(\d{1,2})$/)
  if (hm) {
    const hh = Number(hm[1])
    const mm = Number(hm[2])
    if (hh > 23 || mm > 59) return null
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
  }

  return null
}

/**
 * 从原句里识别「借入借出」意图
 *
 * ★ 为什么需要它（用户反馈的真 bug）★
 *   用户说「还给姐姐200元」，模型把它当成了**转账**：
 *   「还给 X」这种句式看着确实像「A 转给 B」，
 *   但「姐姐」是**人**，不是账户 ——
 *   于是 toAccount 匹配不到任何账户，
 *   整条记录被丢成「转账缺少目标账户」，用户什么也没记上。
 *
 *   借还这件事的本质是**收支**，不是账户间转账：
 *     还给别人钱     -> 支出，分类「借款归还」
 *     别人还我钱     -> 收入，分类「借款收回」
 *     向别人借钱     -> 收入，分类「借入」
 *     借钱给别人     -> 支出，分类「借出」
 *
 *   提示词已经教模型这么做，但模型不保证听话 ——
 *   所以这里再加一道**确定性兜底**：从原句文本自己判断，
 *   命中就纠正模型给的 transfer / 补上正确分类。
 *
 * ★ 顺序很重要 ★
 *   「还给我」同时含「还给」和「给我」，
 *   必须先判「收回」再判「归还」，否则会判反方向。
 *
 * @param {string} text 用户原句（或备注 + 原句）
 * @returns {{type:string, categoryName:string, key:string}|null}
 *   type: 'expense' | 'income'
 *   categoryName: 要挂的分类名（与「系统分类」下的固定子类一致）
 */
export function detectLoanIntent(text) {
  const t = String(text || '')
  if (!t) return null

  /*
   * 依次尝试，先命中先返回。
   * 每条都是「关键词 + 归类」——故意写得窄，
   * 避免「还款」「还价」这种普通说法被误判。
   */
  const RULES = [
    // ---- 别人还我钱：收入，借款收回 ----
    //   「姐姐还我200」「还给我200」「把钱收回来」
    {
      key: 'lendBack',
      type: 'income',
      categoryName: '借款收回',
      re: /还给我|还我|(?:收回|收回来|要回来|还回来)/
    },
    /*
     * ★ 「别人借给我」必须排在「我借给别人」前面（bug 修复）★
     *
     * ★ 用户反馈 ★
     *   「某某某借给我」应该是「借入」，它会识别为「借出」，
     *   而且金额又识别成了正数。
     *
     * ★ 为什么会错 ★
     *   下面那条 lendOut 的正则里有 `借给`，
     *   而「张三借给我30」里**确实含「借给」两个字**，
     *   于是先命中 lendOut → 判成支出 / 借出。
     *   但语义完全相反：钱是**进来**的。
     *
     * ★ 怎么分辨“谁借给谁” ★
     *   中文里「A 借给 B」=钱从 A 到 B。
     *   所以只有 B 是「我」时才是借入：
     *     · 某某借给我 / 某某借了 200 给我  → 借入（收入）
     *     · 我借给某某 / 借给某某            → 借出（支出）
     *   正则写成：「借给 / 借了...给」后面紧跟着「我」。
     *   ★ 为什么不能只看有没有「我」★
     *     「我借给张三」里也有我，但那个我在**借给前面**（是主语）。
     *     关键是相对位置：「我」在借给后面才是受动方。
     *
     *   额外补一句：「借了钱给我」「借了 200 给我」也要算借入，
     *   中间可能夹着金额和量词，所以用 {0,6} 的宽容匹配。
     */
    {
      key: 'lendToMe',
      type: 'income',
      categoryName: '借入',
      re: /借给我|借了.{0,6}给我|借了钱给我|借钱给我/
    },
    // ---- 我借钱给别人：支出，借出 ----
    //   「借给姐姐200」「借钱给朋友」
    {
      key: 'lendOut',
      type: 'expense',
      categoryName: '借出',
      re: /借给|借出|借钱给|借了.{0,4}给/
    },
    // ---- 我向别人借钱：收入，借入 ----
    //   「向姐姐借了200」「跟同事借500」「找朋友借」
    {
      key: 'borrowIn',
      type: 'income',
      categoryName: '借入',
      re: /向.{0,8}借|跟.{0,8}借|找.{0,8}借|借来|借到/
    },
    // ---- 我把钱还给别人：支出，借款归还 ----
    //   「还给姐姐200」「还同事500」「还回500」「归还」「偿还」
    //
    //   ★ 强关键词 / 弱关键词 ★
    //     强关键词（还给 / 还回 / 归还 / 偿还 / 还钱）本身足够明确。
    //     弱关键词就是一个「还」字 —— 用户很少说全「还给」，
    //     更多是「还同事500」「还了300」。
    //
    //   ★ 但「还」太常见，必须前后都设防 ★
    //     后接这些字不是借还：
    //       还价 / 还是 / 还有 / 还要 / 还款 / 还能 / 还在 / 还得 /
    //       还好 / 还行 / 还没（「还款」尤其重要：信用卡还款是转账）
    //     前置这些字不是借还：
    //       不还 / 没还 / 未还 / 别还 / 先还 / 再还 / 是否还
    //       —— 都是「还没还钱」的意思，不能记成「借款归还」
    //
    //   ★ 前置断言要包住整个分支组 ★
    //     写成 `A|(?<!C)还` 时断言只作用于最后一个分支，
    //     「是否还给」这种会被强关键词分支命中。
    //     所以把 lookbehind 提到分组外面：`(?<!C)(?:A|B)`。
    {
      key: 'borrowBack',
      type: 'expense',
      categoryName: '借款归还',
      re: new RegExp(
        '(?<![不没未别先再否想真太很需也才刚又])' +
        '(?:还给|还回|归还|偿还|还钱|把钱还|' +
        /*
         * 弱关键词：光秃秃一个「还」，后面再设两道防。
         * 第一道是「还房贷 / 还车贷 / 还信用卡 / 还花呗 / 还白条…」——
         * 这些是固定账单，不是人情借还，命中后不能把模型已经解析对的
         * 转账（信用卡还款）或居住分类改写成「借款归还」。
         */
        '还' + `(?!(?:${NON_LOAN_AFTER_HAI}))` +
        '(?![价钱是有要能在得好的行不会可款剩差算用需想真太很没]))'
      )
    }
  ]

  for (const rule of RULES) {
    if (rule.re.test(t)) {
      return { key: rule.key, type: rule.type, categoryName: rule.categoryName }
    }
  }

  return null
}

/**
 * 校验并归一化单条记录
 * 导出供单测
 * @returns {{ok: boolean, item?: object, reason?: string}}
 */
export function validateItem(raw, ctx) {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, reason: '记录不是对象' }
  }

  // 金额
  const cents = toCents(raw.amount)
  if (!cents) {
    return { ok: false, reason: `金额无效: ${JSON.stringify(raw.amount)}` }
  }

  /*
   * ★ 币种识别（AI 只做判断，不碰汇率）★
   *   AI 返回的 currency 必须落在白名单里，否则一律当人民币 ——
   *   模型可能编出 "RMB"/"￥"/"Yen" 这类非标准写法，不能让它们入库。
   *   ★ 这里只有币种代码，没有汇率 ★
   *     汇率由调用方（TxnPanel / 补记流程）从 exchange_rate 表或接口取，
   *     计算也在那边做 —— AI 全程不参与金额换算。
   */
  const rawCurrencyText = String(raw.currency || '').trim()
  const rawCurrency = rawCurrencyText.toUpperCase().replace(/\s+/g, '')
  let currency = 'CNY'
  if (rawCurrency) {
    /*
     * ★ 未知币种必须拒绝，不能静默按人民币记 ★
     *   「2000 日元」被归一成 CNY 后，金额会原样写成 ¥2000，
     *   误差是 20 倍级别。宁可让这一条进 warnings 让用户补，
     *   也不能把错钱记进账本。
     */
    const mapped = CURRENCY_ALIASES[rawCurrency] || CURRENCY_ALIASES[rawCurrencyText]
    if (mapped) {
      currency = mapped
    } else if (SUPPORTED_CURRENCIES.some((c) => c.code === rawCurrency)) {
      currency = rawCurrency
    } else {
      return {
        ok: false,
        reason: `无法识别币种「${rawCurrencyText}」，请写成 ${CURRENCY_CODES} 里的代码`
      }
    }
  }

  // 类型：非法值退化为支出（记账里支出最常见）
  let type = String(raw.type || '').toLowerCase().trim()
  if (!VALID_TYPES.includes(type)) {
    type = 'expense'
  }

  /*
   * ★ 借入借出兜底（必须在分类解析之前）★
   *   「还给姐姐200元」这类句子会被模型误判成 transfer，
   *   而「姐姐」不是账户 -> toAccount 解析不出来 -> 整条被丢弃。
   *   这里从原句自己判断借还意图，命中就：
   *     1. 把 type=transfer 纠正成真正的收支方向
   *     2. 记下应该挂的分类名，给下面的分类解析兜底
   */
  const intentText = [ctx.hintText, raw.note].filter(Boolean).join(' ')
  const loanIntent = detectLoanIntent(intentText)

  /*
   * ★ 方向以原句为准，不只纠正 transfer（bug 修复）★
   *
   * ★ 用户反馈 ★
   *   「某某某借给我」应该是「借入」，它会识别为「借出」。
   *
   * ★ 旧写法的漏洞 ★
   *   只在 `type === 'transfer'` 时才用 loanIntent 纠正方向。
   *   但模型很容易把「张三借给我」直接判成 expense
   *   （因为它看到了「借给」，而没分清谁给谁）——
   *   那时候 type 已经是 expense，不是 transfer，所以方向永远不会被纠正，
   *   最后落库成「支出 + 借出」，与用户说的完全相反。
   *
   * ★ 为什么现在可以无条件采信 loanIntent ★
   *   detectLoanIntent 看的是**用户自己说的话**（hintText + note 原文），
   *   而 type 是模型推断出来的。原文比推断可靠 ——
   *   「借给我」三个字写在那儿，谁也没法辩记成别的方向。
   *
   *   而且 detectLoanIntent 本身写得很窄（只匹配借还专用的说法，
   *   并且对「还」字设了前后防），误判风险已经在那一层控制了。
   */
  if (loanIntent && type !== loanIntent.type) {
    type = loanIntent.type
  }

  // 日期
  const occurredDay = toDayKey(raw.date !== undefined ? raw.date : raw.dayOffset, ctx.baseDate)

  // 时刻：模型没给就留空，落库时按「此刻」处理
  let occurredTime = null
  const rawTime = raw.time !== undefined ? raw.time : raw.timeText
  if (rawTime !== undefined && rawTime !== null) {
    occurredTime = toTimeText(rawTime)
  }
  // 模型没给 time 字段时，试着从原句里捞「晚上8点」这类说法
  if (!occurredTime) {
    const hint = [raw.note, ctx.hintText].filter(Boolean).join(' ')
    const m = hint.match(/(早上|上午|中午|下午|傍晚|晚上|夜里|凌晨)?\s*\d{1,2}\s*[点:：]\s*(半|\d{1,2})?\s*分?/)
    if (m) {
      const guess = toTimeText(m[0])
      if (guess) {
        // 只在原句里明确出现「点/:」时才采信
        occurredTime = guess
      }
    }
  }

  /*
   * ★ 说了之前的日期但没说具体时间 → 当天 23:59（用户本轮第 2 条）★
   *   用户原话：「AI 记账说之前的日期但是没有说具体时间时，
   *   添加到要求日期的 23:59」。
   *
   * ★ 为什么是 23:59 而不是不给时间 ★
   *   不给时间时，落库会用「此刻」（现在几点就是几点）。
   *   但「昨天午饭 45」是一件已经发生的事，它不可能发生在
   *   “昨天的现在这个时刻”之后。用当天 23:59 表示「这一天内的事，
   *   具体哪个点不知道」，日期不会因为时区/跨天而漂移到第二天。
   *
   * ★ 只对「不是今天」生效 ★
   *   今天的记账用现在的时刻最准（用户就是刚花的钱）；
   *   只有回溯到之前的日子，才需要一个「那一天的尽头」。
   */
  if (!occurredTime) {
    const todayKey = toDayKey(undefined, ctx.baseDate || new Date())
    if (occurredDay && occurredDay !== todayKey) occurredTime = '23:59'
  }

  /*
   * ★ 模型点名了内部口径分类 → 整条拒绝（本轮用户第 6 条）★
   *   这类分类的金额、账户、备注都是结清/报销逻辑算出来的，
   *   让它记成普通流水会让那套自动计算对不上账。
   *   静默改成兜底分类反而更糟：用户以为记对了，实际分类是错的。
   */
  if (raw.category && type !== 'transfer' && isInternalOnlyCategory(String(raw.category).split('/').pop())) {
    return { ok: false, reason: `「${String(raw.category)}」只能由系统自动生成，不能手动或 AI 记账` }
  }

  // 分类：按名称或 id 匹配，优先二级分类
  let categoryId = null
  let categoryName = ''
  const rawCat = raw.category
  if (rawCat && type !== 'transfer') {
    // 提示文本 = 备注 + 原句，用来在一级分类下猜二级
    const hint = [raw.note, ctx.hintText].filter(Boolean).join(' ')
    /*
     * ★ 分类必须和收支方向一致 ★
     *   模型偶尔会把支出归到「工资」这类收入分类。
     *   只校验「名字存在」挡不住，必须在匹配时按 type 过滤。
     */
    const hit = matchCategory(rawCat, ctx.categories, hint, type)
    /*
     * ★ 内部口径分类不接受（本轮用户第 6 条）★
     *   借入利息 / 借出坏账 / 借出利息 / 借入未还 / 报销坏账 / 报销盈余
     *   是结清、报销自动算出来的，AI 选到会把那套计算搞乱。
     *   候选列表已经把它们过滤掉了，这里是模型硬编名字时的兜底。
     */
    if (hit && !isInternalOnlyCategory(hit.name)) {
      categoryId = hit.id
      categoryName = hit.name
    }
  }

  /*
   * ★ 借入借出兜底：按意图强制挂到正确的分类 ★
   *
   * 模型可能给了个别的分类（把「还给姐姐」记成「人情往来/送礼」），
   * 也可能因为原本判成 transfer 而根本没给分类。
   * 既然我们已经从句子里认出了借还意图，这里就把它钉到
   * 「系统分类」下对应的固定子类上 ——
   * 否则借入借出页面按分类统计时抓不到这一笔。
   */
  if (loanIntent) {
    /*
     * ★ 只挂到「系统分类」下的固定子类 ★
     *   分类表允许用户自建同名分类（修复后创建会被拦，
     *   但老库里可能已经有）。按名字全局 find 可能挂到用户分类上，
     *   借入借出页就抓不到这一笔了。
     */
    const target = findSystemCategory(ctx.categories, loanIntent.categoryName, loanIntent.type)
    if (target) {
      categoryId = target.id
      categoryName = target.name
    } else {
      /*
       * 分类还不存在（老库没跑迁移 / 用户删过）。
       * 这时不能硬塞一个不存在的 id —— 留空，交给
       * parseMessageToTransactions 的分类兜底流程，
       * 至少把这笔记成正确的收支方向，别整条丢掉。
       */
      categoryId = null
      categoryName = ''
    }
  }

  /*
   * ★ 微信/支付宝「收到」钱但没说用途 → 红包礼金（用户要求）★
   *
   * ★ 场景 ★
   *   「微信收到 200」「支付宝收款 88」这类收入，用户没说这笔钱是什么
   *   （工资、退款、报销、还款…都没有提），朋友之间发红包/转账是最常见的。
   *   提示词已经教模型这么做，但模型不保证听话，
   *   所以这里再加一道确定性兜底。
   *
   * ★ 为什么只在「分类空着或是兜底类」时才改 ★
   *   用户说了用途（工资/退款/还款…）时模型选到的分类不能抢；
   *   只有模型没给分类、或只给了「其他收入」这种泛类时，才挂红包礼金。
   *
   * ★ 方向也一起纠正 ★
   *   「收到 / 收款 / 到账」明确是钱进来，模型判成支出时改回 income。
   *   「发红包 / 给别人转钱」不算 —— detectGiftIncomeIntent 内部已经排除。
   */
  if (detectGiftIncomeIntent(intentText)) {
    const giftTarget = findGiftIncomeCategory(ctx.categories)
    if (giftTarget) {
      type = 'income'
      const currentCat = ctx.categories.find((c) => c.id === categoryId)
      const isGeneric = !categoryId || /其他|其它|杂项|未分类|不明/.test(String(currentCat && currentCat.name))
      if (isGeneric) {
        categoryId = giftTarget.id
        categoryName = giftTarget.name
      }
    }
  }

  // 账户
  let accountId = null
  let accountName = ''
  const rawAcc = raw.account
  if (rawAcc) {
    const hit = matchByNameOrId(rawAcc, ctx.accounts)
    if (hit) {
      accountId = hit.id
      accountName = hit.name
    }
  }

  // 转账目标账户
  let toAccountId = null
  let toAccountName = ''
  if (type === 'transfer') {
    const rawTo = raw.toAccount || raw.to_account
    if (rawTo) {
      const hit = matchByNameOrId(rawTo, ctx.accounts)
      if (hit) {
        toAccountId = hit.id
        toAccountName = hit.name
      }
    }

    // ★ 模型漏了 toAccount（或 account）时，用原句自己找一遍 ★
    //   「微信转给支付宝200元」这类句式模型偶尔只给一半。
    const hint = [raw.note, ctx.hintText].filter(Boolean).join(' ')
    if (hint) {
      const dir = parseTransferDirection(hint, ctx.accounts)
      if (dir.from && dir.to) {
        if (!accountId) {
          accountId = dir.from.id
          accountName = dir.from.name
        }
        if (!toAccountId) {
          toAccountId = dir.to.id
          toAccountName = dir.to.name
        }
      }
    }

    // ★ 组合账户守卫（转账转入）★
    //   转入方不能是组合账户（钱只能从组合出、不能进组合）。
    //   模型可能误选，清掉后下面会报「转账缺少目标账户」。
    const toAcc = ctx.accounts.find((a) => a.id === toAccountId)
    if (toAcc && toAcc.isCombo) {
      toAccountId = null
      toAccountName = ''
    }

    // 转账必须有目标账户，且不能与来源相同
    if (!toAccountId) {
      return { ok: false, reason: '转账缺少目标账户' }
    }
    if (accountId && accountId === toAccountId) {
      return { ok: false, reason: '转出与转入账户不能相同' }
    }
  }

  /*
   * ★ 组合账户守卫（账户）★
   *   组合账户只能用于「支出」（日常碰一碰/自动续费）；
   *   收入、转账都不能用组合（钱不能进虚拟账户、转账两端须落真实账户）。
   *   AI 候选列表里包含组合账户，它可能误选 —— 这里清掉，
   *   让 parseMessageToTransactions 补一个真实默认账户。
   */
  const srcAcc = ctx.accounts.find((a) => a.id === accountId)
  if (srcAcc && srcAcc.isCombo && type !== 'expense') {
    accountId = null
    accountName = ''
  }

  // 标签
  const tagIds = []
  if (Array.isArray(raw.tags)) {
    for (const t of raw.tags) {
      const hit = matchByNameOrId(t, ctx.tags)
      if (hit && !tagIds.includes(hit.id)) tagIds.push(hit.id)
    }
  }

  // 备注
  const note = typeof raw.note === 'string' ? raw.note.trim().slice(0, 100) : ''

  return {
    ok: true,
    item: {
      type,
      /*
       * ★ amount_cents 此时是**原币金额**，不是人民币 ★
       *   调用方（TxnPanel / 补记流程）负责乘汇率折成人民币再入库。
       *   currency 就是给它们判断要不要折算用的。
       */
      amount_cents: cents,
      currency,
      category_id: categoryId,
      category_name: categoryName,
      account_id: accountId,
      account_name: accountName,
      to_account_id: toAccountId,
      to_account_name: toAccountName,
      occurred_day: occurredDay,
      occurred_time: occurredTime,
      tag_ids: tagIds,
      note,
      // 标记：分类/账户是模型给的还是我们兜底的
      categoryFromAi: !!categoryId,
      accountFromAi: !!accountId
    }
  }
}

/**
 * 在分类树里找「系统分类」下的固定子类。
 *
 * 分类 id 会随导入变化，名字才是稳定语义；但名字必须配合
 * 「父级是系统分类」一起判断，否则用户自建的同名分类会被误认。
 */
function findSystemCategory(categories, name, type) {
  const list = Array.isArray(categories) ? categories : []
  const groupIds = new Set(
    list
      .filter((c) => !c.parent_id && SYSTEM_PRESET_GROUP_NAMES.includes(c.name))
      .map((c) => c.id)
  )
  return list.find(
    (c) => c.name === name && c.type === type && groupIds.has(c.parent_id)
  ) || null
}

/**
 * 找「红包礼金」这个收入分类。
 *
 * ★ 为什么不走 findSystemCategory ★
 *   红包礼金是默认收入分类里的**一级分类**（没有父级），
 *   而 findSystemCategory 专门找「系统分类」组下面的固定子类，口径不同。
 *
 * ★ 两步查找 ★
 *   1. 先按默认名字精确找「红包礼金」；
 *   2. 老库/用户改过名字时，退到任意名字含红包/礼金的收入分类。
 *   找不到就返回 null（这条兜底静默放弃，交给原有分类兜底）。
 */
function findGiftIncomeCategory(categories) {
  const list = Array.isArray(categories) ? categories : []
  return list.find((c) => c.type === 'income' && c.name === '红包礼金')
    || list.find((c) => c.type === 'income' && /红包|礼金|压岁钱|份子钱/.test(String(c.name || '')))
    || null
}

/**
 * 判断原句是不是「收到一笔钱、但没说用途」的红包/礼金场景。
 *
 * ★ 正向条件 ★
 *   · 明确出现「红包 / 礼金 / 压岁钱 / 份子钱」，且有「收到 / 收了 / 领了」；
 *   · 或者出现收款平台（微信 / 支付宝 / QQ / 收款码 / 转账）+ 收款动词
 *     （收到 / 收款 / 收了 / 领了 / 入账 / 到账），且没说用途。
 *
 * ★ 反向条件（命中就返回 false）★
 *   · 说了用途：工资、奖金、报销、退款、还款、借、利息、分红、
 *     租金、货款、佣金、提成、兼职、稿费、卖…
 *   · 是花钱方向：付、支付、花、买、消费、发红包、给红包…
 *     「微信收到货后付 200」这类句子不能被当成收入。
 *
 * ★ 为什么写得这么窄 ★
 *   这个兜底会把分类改成红包礼金、方向改成收入，
 *   误判的代价比「没兜底」大得多。宁可漏判交给模型，也不要错判。
 *
 * @param {string} text 备注 + 原句
 * @returns {boolean}
 */
export function detectGiftIncomeIntent(text) {
  const t = String(text || '')
  if (!t) return false

  const hasGift = /红包|礼金|压岁钱|份子钱/.test(t)
  const hasReceive = /收到|收款|收了|领了|收下|入账|到账|进账/.test(t)
  /*
   * 注意「支付宝」里含「支付」两个字 —— 这里不能匹配光秃秃的「支付」，
   * 否则「支付宝收款」会被当成付款方向。用「支付了 / 支付给」这种带宾语的写法。
   */
  const hasGive = /发红包|给红包|送给|送红包|发出|包了|付款|支付了|支付给|付了|花了|买了|消费/.test(t)

  if (hasGift) {
    // 红包 + 收到 + 不是发出去 → 典型红包收入
    return hasReceive && !hasGive
  }

  /*
   * 说了用途就不抢分类。
   * 「还我 / 还了」并进还款类：别人还钱不是红包。
   */
  if (/工资|薪|奖金|报销|退款|退货|还款|还我|还了|还钱|借|利息|分红|租金|房租|货款|尾款|佣金|提成|兼职|稿费|卖/.test(t)) {
    return false
  }
  if (hasGive) return false

  const hasPlatform = /微信|支付宝|QQ|收款码|扫码|转账/.test(t)
  return hasPlatform && hasReceive
}

/**
 * 分类匹配
 *
 * ★ 速记必须落到二级分类 ★
 *   一级分类是「统计口径」（餐饮、居住…），用户记的是具体花在哪
 *   （午餐、房租、外卖…）。所以：
 *     1. 候选列表只给**叶子分类**（没有下级的那些）；
 *        一级分类只有在「自己没有二级」时才作为候选（如「其他」）。
 *     2. 匹配时**优先命中二级分类**，同名时二级优先。
 *     3. 模型只给了一级分类时，用「备注/原句」里的关键词在它的二级里再猜一次。
 */

/**
 * 从原句里解析转账方向
 *
 * 模型有时会漏掉 toAccount 字段（尤其句式复杂时）。
 * 这里用规则从原句里再找一遍：
 *   「A转给B」「A转到B」「从A转B」「A转B」「A给B」
 *
 * @param {string} text 用户原句
 * @param {Array} accounts 可选账户
 * @returns {{from:object|null, to:object|null}}
 */
export function parseTransferDirection(text, accounts = []) {
  const t = String(text || '')
  const list = accounts || []
  if (!t || list.length === 0) return { from: null, to: null }

  // 「从X转…」/「X转给Y」这类句式
  const patterns = [
    /从\s*(.+?)\s*转(?:给|到|入)/,
    /(.+?)\s*转(?:给|到|入)\s*(.+)/,
    /(.+?)\s*转\s*(.+)/,
    /(.+?)\s*给\s*(.+)/
  ]

  for (const re of patterns) {
    const m = t.match(re)
    if (!m) continue

    const a = findAccountInText(m[1], list)
    const b = findAccountInText(m[2], list)

    // 「从X转Y」：X 是转出方，Y 是转入方
    if (a && b && a.id !== b.id) {
      return { from: a, to: b }
    }
    // 「X转给Y」：X 是转出方，Y 是转入方
    if (a && b && a.id !== b.id) {
      return { from: a, to: b }
    }
  }

  // 退一步：句子里出现两个不同账户名，猜第一个是转出、第二个是转入
  const hits = []
  for (const acc of list) {
    if (acc.name && t.indexOf(acc.name) !== -1) hits.push(acc)
  }
  if (hits.length >= 2) {
    return { from: hits[0], to: hits[1] }
  }

  return { from: null, to: null }
}

/**
 * 在一段文字里找出账户名
 * 优先匹配更长的名字（避免「微信」抢在「微信零钱」前面命中）
 * @returns {object|null}
 */
function findAccountInText(text, accounts = []) {
  const t = String(text || '')
  if (!t) return null

  let best = null
  for (const acc of accounts || []) {
    const name = String(acc.name || '')
    if (!name) continue
    if (t.indexOf(name) === -1) continue
    if (!best || name.length > String(best.name).length) best = acc
  }
  return best
}

/**
 * 构造给模型看的分类候选
 *
 * ★ 「系统分类」下的固定子类用短名，不加路径前缀 ★
 *   那一组是「借出 / 借款归还 / 借入 / 借款收回 / 对账支出 / 对账收入」，
 *   用户说的是「还给姐姐200」而不是「系统分类/借款归还」。
 *   如果给模型的标签是「系统分类/借款归还」，
 *   它很容易觉得不贴切而去选「人情往来/送礼」——
 *   这正是「还给姐姐」记错分类的原因之一。
 *   所以这几个直接给短名（「借款归还」），模型一眼就能对上。
 *
 * 其它分类仍然给「一级/二级」完整路径。
 *
 * @param {Array} categories 全部分类（含二级）
 * @returns {Array<{id:string,label:string,type:string,isLeaf:boolean}>}
 */
export function buildCategoryOptions(categories = []) {
  const list = categories || []
  const parents = list.filter((c) => !c.parent_id)
  const out = []

  for (const p of parents) {
    const children = list.filter((c) => c.parent_id === p.id)
    // 系统分类：子类直接给短名（新旧两个组名都认）
    const isPreset = SYSTEM_PRESET_GROUP_NAMES.includes(p.name)

    if (children.length === 0) {
      // 没有二级，一级本身就是最细的粒度
      if (!isInternalOnlyCategory(p.name)) {
        out.push({ id: p.id, label: p.name, type: p.type, isLeaf: true })
      }
    } else {
      for (const c of children) {
        /*
         * ★ 内部专用分类不给模型看（用户第 9 条）★
         *   借入利息 / 借出坏账 / 借出利息 / 借入未还 / 报销坏账 / 报销盈余
         *   是系统自己写的口径，让模型选到会污染那套自动计算：
         *   比如「报销坏账」被当成普通支出记一笔，报销台账就对不上了。
         */
        if (isInternalOnlyCategory(c.name)) continue
        out.push({
          id: c.id,
          label: isPreset ? c.name : `${p.name}/${c.name}`,
          type: c.type || p.type,
          isLeaf: true
        })
      }
    }
  }

  return out
}

/**
 * 从一段文字里猜某个一级分类下的哪个二级分类
 *
 * 做法分三档打分，取分最高的：
 *   1. 分类名**原样出现在**文字里（如「外卖」出现在「点了外卖」）—— 最强信号
 *   2. 分类名里**两个字以上**出现在文字里（如「咖啡奶茶」在「买了杯咖啡」里命中「咖啡」）
 *   3. 分类名的**第一个字**出现在文字里（如「午饭」命中「午餐」的「午」）
 *      —— 这一档专门对付「午饭/早饭/晚饭」这类同义不同字的说法
 *
 * @param {Array} children 二级分类
 * @param {string} text 备注 + 用户原句
 * @returns {object|null} 猜中的二级分类，猜不出返回 null
 */
export function guessChildByText(children = [], text = '') {
  const t = String(text || '')
  if (!t || children.length === 0) return null

  let best = null
  let bestScore = 0

  for (const c of children) {
    const name = String(c.name || '')
    if (!name) continue

    let score = 0

    if (t.indexOf(name) !== -1) {
      // 分类名原样出现
      score = 1000 + name.length
    } else {
      let hits = 0
      for (const ch of name) {
        if (t.indexOf(ch) !== -1) hits++
      }
      if (hits >= 2) {
        score = 100 + hits
      } else if (t.indexOf(name[0]) !== -1) {
        // 第一个字命中：午饭 -> 午餐、早饭 -> 早餐
        score = 50
      }
    }

    if (score > bestScore) {
      best = c
      bestScore = score
    }
  }

  return bestScore > 0 ? best : null
}

/**
 * 匹配分类，优先二级
 *
 * @param {*} rawValue 模型给的分类（可能是 id、名字、「餐饮/午餐」）
 * @param {Array} categories 全部分类（含二级）
 * @param {string} hintText 备注 + 原句，用于在一级分类下猜二级
 * @param {string} [expectedType] 'expense' | 'income'；给了就只匹配同类型
 * @returns {object|null} 命中的分类
 */
export function matchCategory(rawValue, categories = [], hintText = '', expectedType = '') {
  if (!rawValue) return null
  const v = String(rawValue).trim()
  if (!v) return null

  /*
   * ★ 内部口径分类不参与匹配（本轮用户第 6 条）★
   *   借入利息 / 借出坏账 / 借出利息 / 借入未还 / 报销坏账 / 报销盈余
   *   只能由结清、报销逻辑写入。
   *   不在这里剔掉的话还有更隐蔽的坏处：模型给出「利息」这种泛词时，
   *   下面的「名字包含」匹配会把它撞到「借出利息」上 ——
   *   一条普通的银行利息收入就被归成了借出结清分类。
   */
  const list = (categories || [])
    .filter((c) => !isInternalOnlyCategory(c.name))
    /*
     * ★ 只保留同类型分类 ★
     *   支出只能落到 expense 分类，收入只能落到 income 分类。
     *   找不到同类型时返回 null，由调用方挂到同类型的兜底分类，
     *   绝不把「工资」挂到一笔支出上。
     */
    .filter((c) => !expectedType || !c.type || c.type === expectedType)

  // 「餐饮/午餐」这种带路径的写法
  if (v.indexOf('/') !== -1) {
    const parts = v.split('/').map((s) => s.trim()).filter(Boolean)
    const leaf = parts[parts.length - 1]
    const byLeaf = list.find((c) => c.name === leaf && c.parent_id)
    if (byLeaf) return byLeaf
    const byLeafAny = list.find((c) => c.name === leaf)
    if (byLeafAny) return byLeafAny
  }

  // 按 id
  const byId = list.find((c) => c.id === v)
  if (byId) return byId

  // 按名字精确匹配 —— 同名时二级优先
  const exact = list.filter((c) => c.name === v)
  if (exact.length > 0) {
    const child = exact.find((c) => c.parent_id)
    const hit = child || exact[0]
    return refineToChild(hit, list, hintText)
  }

  // 按名字包含（模型可能输出「餐饮类」这种）
  const loose = list.filter((c) => c.name && (v.indexOf(c.name) !== -1 || c.name.indexOf(v) !== -1))
  if (loose.length > 0) {
    const child = loose.find((c) => c.parent_id)
    const hit = child || loose[0]
    return refineToChild(hit, list, hintText)
  }

  return null
}

/**
 * 命中的是一级分类且它有二级时，尝试用文字再猜一个二级出来
 */
function refineToChild(cat, list, hintText) {
  if (!cat || cat.parent_id) return cat
  const children = list.filter((c) => c.parent_id === cat.id)
  if (children.length === 0) return cat
  const guess = guessChildByText(children, hintText)
  return guess || cat
}

/** 按名称或 id 在候选列表里找（账户、标签用） */
function matchByNameOrId(rawValue, list) {
  if (!rawValue) return null
  const v = String(rawValue).trim()
  if (!v) return null

  // 先按 id
  let hit = list.find((x) => x.id === v)
  if (hit) return hit

  // 再按名称精确匹配
  hit = list.find((x) => x.name === v)
  if (hit) return hit

  // 最后按名称包含（模型可能输出「餐饮类」这种）
  hit = list.find((x) => x.name && (v.includes(x.name) || x.name.includes(v)))
  if (hit) return hit

  return null
}

/* -------------------------------------------------------------- 报销语义 */

/**
 * 这句话是不是在说「已经报完了」（而不是「这是一笔要报销的支出」）
 *
 * ★ 为什么只认这些词（本轮用户第 5 条）★
 *   待报销由 AI 记账就能标（QuickAddBar 的胶囊检测到「报销」二字就勾上），
 *   但「已报销」意味着钱已到账、可能要算坏账/盈余，必须走报销管理页。
 *   所以这里只匹配明确的「完成态」说法，避免把
 *   「报销的机票钱 2000」这种普通待报销支出也拦掉。
 *
 * @param {string} text 用户原话
 * @returns {boolean}
 */
export function isReimburseDoneText(text) {
  const t = String(text || '')
  if (!t) return false
  /*
   * 完成态关键词：
   *   已报销 / 报销到账 / 到账了 / 报下来了 / 报销下来了 / 报销完了
   *   / 拿到报销 / 收到报销 / 报销款到了
   * 注意不能只匹配「报销」—— 那是待报销。
   */
  return /(已报销|报销到账|报销款到账|报销款到了|已经报销|报销完了|报销下来了|报下来了|拿到报销|收到报销)/.test(t)
}

/* -------------------------------------------------------------- 主入口 */

/**
 * 把一条消息拆成「分句」。
 *
 * AI 会在一句话里解析出多笔（「午饭45，还姐姐200」）。旧实现把整句
 * 当作每一笔的 hintText，借还/时间/转账方向这些确定性兜底会串味：
 * 第二句的「还」会把第一句的午饭也改成「借款归还」。
 * 按标点拆开后，每笔只拿自己那一句做兜底。
 */
export function splitMessageClauses(message) {
  return String(message || '')
    .split(/[，,；;。\n]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * 给某一条解析结果挑「自己的」原文。
 *
 * 优先按条数一一对应；条数对不上时，用备注/金额去包含它的那一句，
 * 都找不到就只给备注（绝不再退整句，避免串味）。
 */
export function pickItemHint(message, raw, index, total) {
  const clauses = splitMessageClauses(message)
  if (clauses.length === total && clauses[index]) return clauses[index]

  const note = String((raw && raw.note) || '').trim()
  if (note) {
    const hit = clauses.find((c) => c.indexOf(note) !== -1)
    if (hit) return hit
  }

  const amount = raw && raw.amount !== undefined && raw.amount !== null
    ? String(raw.amount)
    : ''
  if (amount) {
    /*
     * 用数字边界匹配，避免 200 命中 2000。
     * 金额可能是 45 或 45.5，统一按「前后不是数字/小数点」判断。
     */
    const re = new RegExp(`(^|\\D)${amount.replace('.', '\\.')}(\\D|$)`)
    const hit = clauses.find((c) => re.test(c))
    if (hit) return hit
  }

  return note || (clauses.length === 1 ? clauses[0] : '')
}

/**
 * 用 AI 把一条消息解析成多条记账记录
 *
 * @param {string} text 用户输入
 * @param {object} ctx {
 *   categories: [{id,name,type,parent_id}],
 *   accounts:   [{id,name,type}],
 *   tags:       [{id,name}],
 *   defaultAccountId: string,
 *   baseDate: Date
 * }
 * @returns {Promise<{items: Array, warnings: Array, raw: string}>}
 */
export async function parseMessageToTransactions(text, ctx) {
  const message = String(text || '').trim()
  if (!message) throw new Error('消息为空')

  /*
   * ★ 报销：只拦「已完成报销」的说法，不拦「待报销」（本轮用户第 4、5 条）★
   *
   *   用户明确要求：
   *     · 待报销**可以**被 AI 识别记账（输入里出现「报销」就算待报销）；
   *     · 但「待报销 → 已报销」这一档只能由「报销管理」页确认，
   *       AI 记账和手动记账都不能把它推进到已报销。
   *
   *   旧版这里一见到「报销」二字就整条拒绝，把上面第一条也堵死了；
   *   现在改成只识别「已经报完」的语义（已报销 / 报销到账 / 钱回来了…），
   *   命中才给用户指路，其余「报销」字样交给下面正常记账 + 标记待报销。
   */
  /*
   * ★ 只有「整句就是一笔已报销」时才提前拦截 ★
   *   多笔消息里可能夹着一笔已完成报销（「昨天吃饭200已报销，今天午饭30」），
   *   整句拦截会让另一笔明明可以记的账也记不上。
   *   多笔场景交给下面的逐条判断：命中完成态的那一条跳过并给警告。
   */
  if (splitMessageClauses(message).length <= 1 && isReimburseDoneText(message)) {
    const err = new Error(
      '「已报销」只能在「我的 → 报销管理」里确认：' +
      'AI 记账和手动记账都只能把那笔支出标成「待报销」。'
    )
    err.isReimburseHint = true
    throw err
  }

  const baseDate = ctx.baseDate || new Date()

  // ★ 只把「叶子分类」给模型 ★
  //   一级分类（餐饮、居住…）是统计口径，不是用户记的具体项。
  //   给模型的是「餐饮/午餐」这种二级分类，让它直接选到最细的一级。
  const categoryOptions = buildCategoryOptions(ctx.categories)
  const categoryLabels = categoryOptions.map((c) => c.label)

  /*
   * ★ 提示词辅助：只用来看清楚「有哪些已有分类」★
   *
   *   这两个列表**只拼进提示词**，不参与任何匹配逻辑：
   *     · parentNames —— 有二级的一级分类名（「餐饮食品」「购物消费」…）
   *       给模型当「上位概念」，帮它把「买猫粮」这种说法
   *       映射到已有的二级分类上，而不是自己造一个「宠物食品」。
   *     · fallbackNames —— 兜底类（「其他支出」）
   *       跟下面的兜底逻辑保持一致：找不到别的分类时，用它总比空着强。
   */
  const allCats = ctx.categories || []
  const parentNames = allCats
    .filter((c) => !c.parent_id && c.name !== SYSTEM_PRESET_GROUP_NAME)
    .filter((c) => allCats.some((x) => x.parent_id === c.id))
    .map((c) => c.name)
  const fallbackNames = Array.from(new Set(
    allCats
      .filter((c) => !c.parent_id && /其他|杂项|未分类|不明/.test(c.name))
      .map((c) => c.name)
  ))

  const accountNames = ctx.accounts.map((a) => a.name)

  const systemPrompt = `你是一个记账助手，负责把用户的一句话解析成结构化的记账记录。

规则：
1. 只输出 JSON 数组，不要任何解释、注释或 markdown 代码块。
2. 一句话里可能包含多笔收支，要全部拆开，每笔一个对象。
3. 如果某条信息没提到，用 null 或者省略该字段，不要编造。
4. amount 只填数字（单位：元），不要带货币符号。
5. type 只能是 "expense"（支出）、"income"（收入）、"transfer"（转账）。
5b. **currency：外币币种代码，只做识别，绝不算汇率**
   - 用户提到外币时填对应代码，从这份白名单里选：
     ${CURRENCY_CODES}
   - 没提到外币、或提到人民币，一律填 "CNY"。
   - **amount 填用户说的那个数（原币金额）**，不要自己换算成人民币。
   - **绝对不要输出汇率** —— 汇率由程序从接口取，你给了也是错的。
   - 例：「在东京花了 2000 日元」→ {"amount": 2000, "currency": "JPY"}
   - 例：「午饭 45」→ {"amount": 45, "currency": "CNY"}
6. category 必须从给定的分类列表里选，且**必须选最具体的那一级**（形如「餐饮食品/日常三餐」）。
   - 给的分类列表里每项都是「一级/二级」这种完整路径，直接原样填进 category 字段；
     少数几项是短名（如「借款归还」「借出」），也原样填。
   - 不要只填一级（如「餐饮食品」）。若列表里只有一级分类没有二级，才填一级。
   - **分类必须和 type 一致**：支出只能选支出分类，收入只能选收入分类。
     例：一笔支出绝不能填「工资」这种收入分类。
   - 选不到就给 null，不要编造分类名。
7. **★★ 优先归到已有分类：只能用列表里的，绝不自己造 ★★**
   - **只能从下面给的分类列表里选**。列表里没有的分类名一律不要输出。
   - **优先归到已有的、语义最接近的那一项**，按这个顺序判断：
     a) 先找语义**完全一致**的：例「买咖啡」→ 列表里表示咖啡/饮品的那一项；
     b) 再找**上位概念里语义最近**的：例「买猫粮」，列表里没有「宠物食品」，
        就归到列表里最接近的日用品那一项（如「购物消费/家居日用」这种已经存在的）；
     c) 实在找不到能沾边的，才用**兜底类**。
   - **不要新建列表里没有的分类名**。哪怕用户原句里出现了某个词
     （「猫粮」「宠物」「健身卡」……），只要那个词不在列表里，
     它就只是**备注**，不是分类名。
   - **宁可归到兜底类，也不要归到一个不存在的分类** ——
     编出来的名字程序匹配不到，分类会变成空，整条记录只能走兜底，
     等于这句话白记了。优先级：**已有分类 > 兜底类 > 不存在的分类**。
   - 实在对不上列表里任何一项，就给 null（程序会自动挂到兜底类），
     但**绝对不要**输出列表以外的分类名。
7b. **★★ 微信/支付宝「收到」钱但没说用途 → 默认红包礼金 ★★**
   - 「微信收到 200」「支付宝收款 88」「收到一笔转账 500」这类句子：
     钱进来了，但没说是工资、退款、报销、还款还是卖东西，
     默认选列表里的「红包礼金」（没有这一项时选语义最接近红包/礼金的收入分类）。
     朋友之间发红包/微信转账是最常见的场景。
   - 只能用在 type="income" 上；方向必须是收入，不能记成支出或转账。
   - 只要用户说了用途（工资、奖金、退款、报销、还款、房租、货款…），
     就按用途选分类，**不要**套红包礼金。
   - 相反方向不算：发红包、给别人转钱、付款是支出，不是这条规则。
   - 例：「微信收到 88」→ {"amount": 88, "type": "income", "category": "红包礼金"}
8. account 必须从给定的账户名列表里选，选不到就给 null。
9. **转账（transfer）必须同时给出转出账户 account 和转入账户 toAccount**。
   - 例：「微信转给支付宝200元」→ account="微信"，toAccount="支付宝"
   - 例：「从支付宝转到招商卡」→ account="支付宝"，toAccount="招商卡"
   - 两个字段都必须从账户名列表里选，不要编造。
   - 只有在句子明确表达了「A 转给 B」「A 转到 B」「从 A 转 B」这类方向时才用 transfer；
     如果只有一个账户出现，那是收支不是转账。
   - 转账不需要 category，给 null 即可。
10. **★★ 借入借出（最容易错的地方，务必按下面的判断）★★**

   借钱/还钱的对象是「人」（姐姐、同事、朋友、爸妈…），
   **不是账户** —— 所以这四种情况**一律不是 transfer**，
   而是普通收支，分类从「系统分类」下选：

   | 用户怎么说 | type | category |
   |---|---|---|
   | 借给姐姐200、借钱给朋友500 | expense | 借出 |
   | 还给姐姐200、还同事500、归还、偿还 | expense | 借款归还 |
   | 向姐姐借了200、跟同事借500、找朋友借钱、xxx借给我30 | income | 借入 |
   | 姐姐还我200、收回借出的钱、还给我300 | income | 借款收回 |

   ★ 判断口诀 ★
     - 钱**离开**我 → expense：「我借给xxx」= 借出；「还给 / 归还 / 偿还」= 借款归还
     - 钱**回到**我 → income ：「向…借 / 跟…借 / xxx借给我」= 借入；「…还我 / 收回」= 借款收回
   ★ 特别注意 ★
     - 「还给姐姐200元」是**支出 + 借款归还**，绝不因为含「给」字就判成转账。
     - 「姐姐还我200」是**收入 + 借款收回**，方向与上一条相反，别弄反。
	 -  我借给xxx是借出，xxx借给我是借入，务必分清楚
     - 只有两边都是**账户列表里的账户**（如「微信转支付宝」）才是 transfer。
       如果句子里出现的「对方」不在账户列表里，那就不是转账。

   ★★★ 借款收回 vs 借款归还：只看「还」字前面是谁 ★★★
     「还」字前面的主语决定方向，别被「给 / 了」这些字带跑：

       某某还了30元      → 对方还钱给我 → income + 借款收回  (note = 某某)
       某某还我30元      → 同上           → income + 借款收回
       还了某某某三十元   → 我还钱给对方   → expense + 借款归还 (note = 某某某)
       还给某某某30元     → 同上           → expense + 借款归还
       向某某某借了30元   → 对方借给我     → income + 借入
	   某某某借给我30元   → 对方借给我     → income + 借入
       借给某某某30元     → 我借给对方     → expense + 借出

     判别要点（按顺序判断，命中即停）：
       1. 「还给 / 还了 + 人名」 → 借款归还（我付出）
       2. 「人名 + 还我 / 人名 + 还了」 → 借款收回（我收到）
       3. 「向 / 跟 / 找 + 人名 + 借」 → 借入（我收到）
       4. 「（我）借给 + 人名」 → 借出（我付出）
	   5. 「（人名）借给 + 我」 → 借入（我收到）
     ★ 关键区别 ★
       「某某还了30元」没有宾语 —— 口语里省略的是「我还」，
       意思是「某某（把欠我的钱）还了 30」，所以是**收回**。
       「还了某某某三十元」有宾语 —— 是我还给对方，所以是**归还**。
       两句只差「某某」的位置，方向完全相反，必须逐字看清谁在谓语前。

   ★★★ 这四类的 note 字段必须是「人」★★★
     借出 / 借入 / 借款归还 / 借款收回 的 note **不是描述、是对方的名字**，
     只填那个称呼本身，不要带「借给」「还给」「向」这些动词，也不要带金额。
       「借给姐姐200」      → note = "姐姐"
       「还给同事500」      → note = "同事"
       「向老王借了1000」   → note = "老王"
       「小张还我300」      → note = "小张"
     note 是这四个分类的唯一分组依据，填成「借给姐姐」程序就会把
     「姐姐」和「借给姐姐」当成两个人，管理页里一个人变两行。
     如果原句里**看不出是谁**，note 给 null —— 程序会让用户补填，
     绝不要编一个「朋友」「某人」之类的占位。

11. date 用 "YYYY-MM-DD" 格式；用户说「昨天」「前天」这类相对时间，请换算成具体日期。
12. time 用 "HH:mm" 格式（24 小时制）。用户明确说了几点几分就填那个时间，
    没提时间就给 null（系统会自动记成当前时刻）。
13. **★★ 报销（reimburse）★★**
   - 用户提到「报销」但钱还没回来（「这顿饭要报销」「机票 2000 待报销」）：
     按普通支出记（type="expense"），分类照常选，**不要**自己改分类或金额。
     程序会自动把那笔标成「待报销」，你不用输出任何额外字段。
   - 用户说「已报销 / 报销到账 / 报下来了」这类**已完成**的说法：
     不要输出记录 —— 这部分由「报销管理」页处理（程序会直接提示用户）。
   - 绝对不要选「报销坏账」「报销盈余」「报销到账」这三个分类。

14. note 填这句话里**剩下的描述性内容**，它可以为 null。
   - 只保留「有信息量」的部分：对象、地点、用途、和谁一起（如「打车」「和姐姐吃饭」「东京」）。
   - **必须去掉这些**：金额、币种、时间、分类词，以及「花了 / 用了 / 付了 / 记一笔 / 消费 / 支出」这类动词。
     例：「打车花了 210 港币」→ note 应为 "打车" 或 null，**不能是 "花了"**。
     例：「在东京吃饭花了 2000 日元」→ note 应为 "东京"，"吃饭" 归分类，不要重复。
   - 如果去掉后什么都不剩，就给 null —— **不要**填「花了」「用了」这种没有信息量的残词。
   - 不要自己添加币种或金额（系统会自动加原币标记）。
   - 不要完全使用用户消息原文。

今天的日期是：${toDayKey(baseDate, baseDate)}`

  /*
   * ★ 已记过的人员名单（只在提示词里给模型看）★
   *   借款归还 / 借款收回 的人名必须和之前那笔借出/借入对上，
   *   模型拼错一个字，管理页就会多出一个「新人员」，那笔账永远结不清。
   *   把候选名单给模型，让它优先从里面挑，能大幅减少错别字。
   */
  const knownPeople = Array.isArray(ctx.people) ? ctx.people.filter(Boolean).slice(0, 40) : []

  const userPrompt = `可选分类（请原样使用列表里的完整路径，**不要输出列表以外的分类**）：
${categoryLabels.map((l) => `- ${l}`).join('\n')}
${parentNames.length ? `
上面这些分类归属的一级分类（帮你在心里把说法映射到已有的二级上）：
${parentNames.map((n) => `- ${n}`).join('\n')}
` : ''}${fallbackNames.length ? `
兜底分类（实在对不上上面任何一项时才用；宁可选它，也不要造一个不存在的分类）：
${fallbackNames.map((n) => `- ${n}`).join('\n')}
` : ''}
可选账户：${JSON.stringify(accountNames)}
${knownPeople.length ? `
已经记过的人员（借入 / 借出 / 借款归还 / 借款收回 的 note 优先从这里面选，
写法必须一模一样；确实是新的人再按用户原话填）：
${knownPeople.map((n) => `- ${n}`).join('\n')}
` : ''}

用户消息：${message}

请输出 JSON 数组，每个元素格式：
{"amount": 45.5, "type": "expense", "currency": "CNY", "category": "餐饮食品/日常三餐", "account": "微信", "toAccount": null, "date": "2026-10-27", "time": null, "note": "午饭"}

外币的格式（amount 是原币金额，currency 是币种代码；不要给汇率）：
{"amount": 2000, "type": "expense", "currency": "JPY", "category": "餐饮食品/日常三餐", "account": "微信", "toAccount": null, "date": "2026-10-27", "time": null, "note": "东京晚饭"}

转账的格式（两个账户都在上面的账户列表里）：
{"amount": 200, "type": "transfer", "category": null, "account": "微信", "toAccount": "支付宝", "date": "2026-10-27", "time": null, "note": "转给支付宝"}

借还的格式（对方是人，不是账户，所以是收支不是转账）：
我还没还（支出）：
{"amount": 200, "type": "expense", "category": "借款归还", "account": "微信", "toAccount": null, "date": "2026-10-27", "time": null, "note": "姐姐"}
对方还我（收入）：
{"amount": 200, "type": "income", "category": "借款收回", "account": "微信", "toAccount": null, "date": "2026-10-27", "time": null, "note": "姐姐"}`

  /*
   * ★ 超时用设置页的「记账解析超时（秒）」（settings.ai.timeoutMs）★
   *   以前这里硬编码 20 秒，把设置顶掉了 —— 设置字段成了摆设（用户反馈）。
   *   现在不传 timeoutMs，让 chat() 落到通用档：ai.timeoutMs（默认 30 秒）。
   *
   * ★ 失败重试（用户要求）★
   *   5xx / 429 / 网络故障这类临时性错误自动重试，最多 2 次，退避 1 秒、2 秒。
   *   超时 / 4xx / 内容不可用不重试 —— 理由见 isRetryableAiError 的注释。
   */
  let reply
  let attempt = 0
  while (true) {
    try {
      attempt++
      reply = await chat(
        [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        { maxTokens: 1200, temperature: 0, thinking: false }
      )
      break
    } catch (e) {
      if (attempt <= MAX_PARSE_RETRIES && isRetryableAiError(e)) {
        console.warn(`[ai-parse] 请求失败（${e.message}），${attempt} 秒后自动重试`)
        await new Promise((resolve) => setTimeout(resolve, 1000 * attempt))
        continue
      }
      // 重试都失败了，把「重试过」这个事实带给用户，方便区分「一次就挂」和「救过了没救回来」
      if (attempt > 1) {
        e.message = `${e.message}（已自动重试 ${attempt - 1} 次）`
      }
      throw e
    }
  }

  // ---- 提取 JSON
  let rawItems
  try {
    rawItems = extractJsonArray(reply)
  } catch (e) {
    throw new Error(`解析失败：${e.message}`)
  }

  if (rawItems.length === 0) {
    throw new Error('没有从这句话里识别出记账记录')
  }

  if (rawItems.length > MAX_ITEMS) {
    rawItems = rawItems.slice(0, MAX_ITEMS)
  }

  // ---- 逐条校验
  const items = []
  const warnings = []

  for (let i = 0; i < rawItems.length; i++) {
    /*
     * ★ 每条只拿自己那一句做兜底 ★
     *   整句 hint 会让第二句的「还姐姐」把第一句的午饭改成借款归还。
     */
    const itemHint = pickItemHint(message, rawItems[i], i, rawItems.length)

    // 多笔消息里单独一条是「已报销」→ 跳过这条，不拖累其它条
    if (isReimburseDoneText(itemHint)) {
      warnings.push(
        `第 ${i + 1} 条已跳过：「已报销」只能在「我的 → 报销管理」里确认`
      )
      continue
    }

    const res = validateItem(rawItems[i], {
      categories: ctx.categories,
      accounts: ctx.accounts,
      tags: ctx.tags || [],
      baseDate,
      // 提示文本 = 这一条对应的分句（单笔时就是整句）
      hintText: itemHint
    })

    if (!res.ok) {
      warnings.push(`第 ${i + 1} 条已跳过：${res.reason}`)
      continue
    }

    const item = res.item

    // 账户兜底：模型没给或给的不认识 → 用默认账户
    if (!item.account_id) {
      item.account_id = ctx.defaultAccountId || (ctx.accounts[0] || {}).id || ''
      const acc = ctx.accounts.find((a) => a.id === item.account_id)
      // 防御：组合账户只能用于支出，退到第一个真实账户
      if (acc && acc.isCombo && item.type !== 'expense') {
        const real = ctx.accounts.find((a) => !a.isCombo)
        if (real) { item.account_id = real.id }
      }
      const acc2 = ctx.accounts.find((a) => a.id === item.account_id)
      item.account_name = acc2 ? acc2.name : ''
      item.accountFromAi = false
    }

    // 分类兜底：支出/收入没给分类 → 用「其他支出」这类兜底分类
    //   ★ 不能只认「其他」一个名字 ★
    //     默认分类改版后一级叫「其他支出」，
    //     而用户自己建的也可能叫「其它」「未分类」。
    //     这里按「名字含其他/杂项或未分类」来找，找不到再退到任意一个无二级的兜底分类。
    if (item.type !== 'transfer' && !item.category_id) {
      const sameType = ctx.categories.filter((c) => c.type === item.type && !c.parent_id)
      const other =
        sameType.find((c) => /其他|其它|杂项/.test(c.name)) ||
        sameType.find((c) => /未分类|不明/.test(c.name)) ||
        null
      if (other) {
        item.category_id = other.id
        item.category_name = other.name
      }
      item.categoryFromAi = false
    }

    // ★ 分类细化兜底 ★
    //   模型可能只给了一级分类（「餐饮」），而我们要求落到二级。
    //   这里再用备注 + 原句在它下面猜一个二级；猜不到才保留一级。
    if (item.type !== 'transfer' && item.category_id) {
      const cat = ctx.categories.find((c) => c.id === item.category_id)
      if (cat && !cat.parent_id) {
        const children = ctx.categories.filter((c) => c.parent_id === cat.id)
        if (children.length > 0) {
          const hint = [item.note, itemHint].filter(Boolean).join(' ')
          const guess = guessChildByText(children, hint)
          if (guess) {
            item.category_id = guess.id
            item.category_name = guess.name
            item.categoryRefined = true
          }
        }
      }
    }

    /*
     * 备注兜底：模型没给备注时用这一条自己的分句。
     * 多笔消息下用整句会让每笔都带上别人的内容（「午饭45，还姐姐200」）。
     */
    if (!item.note) {
      item.note = itemHint || message
    }

    if (!item.account_id) {
      warnings.push(`第 ${i + 1} 条已跳过：没有可用账户`)
      continue
    }

    items.push(item)
  }

  if (items.length === 0) {
    throw new Error(warnings.length > 0 ? warnings[0] : '没有识别出有效的记账记录')
  }

  return { items, warnings, raw: reply }
}

/* --------------------------------------------------------- AI 对话问答 */

/**
 * 从模型回复里抠出 JSON 对象。
 *
 * 模型有时会在 JSON 外面裹一层 ```json ... ```，
 * 或者前后带一句「好的，分析如下：」。
 * 这里做几层兜底：
 *   1. 直接 JSON.parse
 *   2. 抠出第一个 {...} 再 parse
 *   3. 抠出第一个 {...} 后做一次「去掉尾逗号」的修正再 parse
 */
function extractJsonObject(text) {
  const raw = String(text || '').trim()
  if (!raw) return null

  // 1. 直接解析
  try {
    const obj = JSON.parse(raw)
    if (obj && typeof obj === 'object') return obj
  } catch (e) {}

  // 2. 抠出第一个 {...}（注意别把字符串里的花括号算进去）
  const start = raw.indexOf('{')
  if (start === -1) return null
  let depth = 0
  let inStr = false
  let escape = false
  let end = -1
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i]
    if (escape) { escape = false; continue }
    if (ch === '\\') { escape = true; continue }
    if (ch === '"') { inStr = !inStr; continue }
    if (inStr) continue
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) { end = i; break }
    }
  }
  if (end === -1) return null

  const slice = raw.slice(start, end + 1)
  try {
    const obj = JSON.parse(slice)
    if (obj && typeof obj === 'object') return obj
  } catch (e) {}

  // 3. 去掉尾逗号再试一次
  try {
    const fixed = slice.replace(/,\s*([}\]])/g, '$1')
    const obj = JSON.parse(fixed)
    if (obj && typeof obj === 'object') return obj
  } catch (e) {}

  return null
}

/**
 * 财务问答：回答关于收入、支出、月报、周报的问题
 *
 * ★ 返回结构化结果（不是纯文本）★
 *   { text, charts, reason }
 *   text   = 回答正文（markdown）
 *   charts = 图表规格数组（只有规格，没有数字！）
 *
 * ★ 为什么不返回纯文本 ★
 *   要画图就得让模型输出结构化数据。
 *   但**绝不让模型输出数字** —— 它可能算错、可能编。
 *   所以模型只说「画哪张图」（类型/维度/标题），
 *   数字由前端拿规格去本地库取（见 api/aiChartData.js）。
 *
 * @param {Array} history  [{role, content}] 最近几轮
 * @param {object} summary 由 getAiSummary 生成的聚合数据
 * @param {object} opt { maxTokens, temperature, thinking, allowCharts }
 */
export async function askFinance(history, summary, opt = {}) {
  const allowCharts = opt.allowCharts !== false

  /**
   * ★ 提示词 ★
   *   老版把回答限制在「150 字以内、不要 markdown 标题」，
   *   那是「能答就行」的标准 —— 用户要的是**分析透彻**。
   *   现在放开长度限制，明确要求：
   *     · 先给结论，再给依据
   *     · 有对比就对比（有环比、有环比就有意义）
   *     · 能画图就画图（但只准给规格，不准自己编数字）
   */
  const chartRule = allowCharts
    ? `
5. 如果回答涉及「构成 / 占比 / 排名 / 趋势」这类适合看图的内容，在 charts 数组里给出图表规格。
   可用的图表类型只有三种：
   - {"type":"donut","dimension":"category","metric":"expense","title":"2025-11 支出构成"}
       环形图：按一级分类看构成
   - {"type":"donut","dimension":"subcategory","metric":"expense","title":"2025-11 支出明细"}
       环形图：按二级分类看构成
   - {"type":"donut","dimension":"category","metric":"income","title":"2025-11 收入构成"}
       用户问收入构成时，metric 必须填 income
   - {"type":"bar","dimension":"category","metric":"expense","title":"2025-11 各类消费对比"}
       条形图：分类之间比大小
   - {"type":"trend","metric":"expense","title":"2025-11 支出趋势"}
       折线图：跟随本次查询区间（摘要里的 range）
   - {"type":"trend","metric":"expense","title":"近30天支出趋势","days":30}
       用户明确说「近 N 天」时才填 days（7~90）
   metric 只能是 "expense" 或 "income"；没提就填 "expense"。
   **title 要用摘要里的 range 开头**，不要固定写「本月」。
   days 只在用户说「近 N 天 / 最近 N 天」时填；区间已经由程序解析好了，其它情况不要填。
   最多给 2 张图。没有必要时就给空数组 []。`
    : `
5. 不要生成图表，charts 一律给空数组 []。`

  const system = `你是一个个人记账助手。请基于下面这份账务摘要回答用户的问题。

本次查询区间：${summary.range || '见摘要'}
摘要数据（JSON）：
${JSON.stringify(summary)}

字段说明：
- top：当前口径（metric）下金额最高的几笔；topExpense / topIncome 分别是支出 / 收入最高的几笔。
  每条含 amount（元）、cat（分类）、account（账户）、note（备注）、day（日期）。
- tags：本次区间用过的标签收支概况（最多 20 个，按收支总额从高到低），
  每项含 expense / income / balance（元）和 count（笔数）；tagCount 是区间内有收支金额的标签总数。
- tagOverview：全部标签的概况（total 总数、used 用过数、archived 已归档数；
  tags 按使用笔数取前 20，每项含 count / expense / income / balance / lastDay）。
  如果用户问的是「一共有多少标签 / 哪些标签最常用」，看 tagOverview；
  问「这个区间某个标签花了多少」，看 tags。
  如果 tagCount 大于 tags.length，说明只展示了前 20 个，不要编造未列出的标签金额。

回答要求：
0. 摘要里的 range 是程序按用户问题解析出的**实际区间**（可能是某个月、某一年、
   最近 N 天、某个节日到年底，或任意起止日）。回答涉及时间时必须用这个区间，
   不要默认说成「本月」，也不要自己改区间。
1. 用简洁的中文口语回答，**先给结论，再给依据**。
2. 涉及金额时用「元」为单位，保留到小数点后两位。
3. 如果摘要里没有用户问的数据，如实说「当前数据里没有这部分信息」，不要编造。
4. 回答要有分析深度：能对比就对比（环比、占比、异常值），能指出趋势就指出趋势，
   trend 里的 bucket 说明是「按天」还是「按月」分桶，不要把所有 label 都当成日。
   能给出结构化的建议就给出，但**不要道德说教**，不要说「建议你节约」这类空话。
5. 可以用 markdown 排版（## 标题、- 列表、**加粗**），让回答更清楚易读。
6. **只输出一个 JSON 对象**，不要在 JSON 前后加任何解释文字、不要用 markdown 代码块包裹。
   格式：
   {"text":"回答正文（markdown）","charts":[]}
   charts 里每一项是图表规格，**只写类型、维度、标题，不要写任何数字** ——
   数字会由程序从本地账本里取，你写了也会被忽略。${chartRule}`

  const messages = [
    { role: 'system', content: system },
    ...history.slice(-8)
  ]

  const reply = await chat(messages, {
    /*
     * ★ maxTokens 不写死，交给 chat() 按设置来 ★
     *   不传的话 chat() 会用 settings.aiChat.maxTokens（默认 8000）。
     *   原来这里写死 2000 —— 深度思考的推理模型光思考就吃光了，
     *   正文一个字都写不出来（content 空 + finish_reason=length）。
     */
    maxTokens: opt.maxTokens,
    temperature: opt.temperature,
    thinking: opt.thinking !== false,
    /*
     * ★ kind: 'chat' —— 告诉 chat() 这是「对话」★
     *   对话要用 settings.aiChat.timeoutMs（默认 120 秒）：
     *   深度思考 + 完整分析可能要一两分钟，
     *   用通用的 30 秒必然超时（这正是「AI 请求超时」的老大难）。
     *
     *   记账解析那边不传 kind，走通用的 30 秒。
     */
    kind: 'chat',
    timeoutMs: opt.timeoutMs
  })

  // 解析结构化结果；解析不了就把整段回复当正文显示（不能让用户看到空白）
  const obj = extractJsonObject(reply)
  if (!obj) {
    return { text: String(reply || '').trim(), charts: [], reason: '' }
  }

  const text = typeof obj.text === 'string' ? obj.text.trim() : ''
  const charts = Array.isArray(obj.charts) ? obj.charts : []

  // 正文为空但有图表 → 至少给一句提示，不能整条消息空着
  return {
    text: text || '（以上是本次查询的数据，详见下方图表）',
    charts,
    reason: ''
  }
}
