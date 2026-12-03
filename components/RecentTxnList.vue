<template>
  <view class="recent-txn">
    <!-- 区块标题 + 右上角「全部 ›」 -->
    <view class="section-head">
      <!-- 多选模式：标题位置显示「已选 N 笔」，右侧变成「取消」 -->
      <text v-if="selectMode" class="section-title">已选 {{ selectedIds.length }} 笔</text>
      <text v-else class="section-title">{{ title }}</text>
      <text v-if="selectMode" class="section-more" @click="exitSelect">取消</text>
      <text v-else-if="showMore" class="section-more" @click="onMore">全部 ›</text>
    </view>

    <!-- 加载中 -->
    <view v-if="loading" class="state-wrap">
      <text class="state-text">加载中…</text>
    </view>

    <!-- 空态 -->
    <view v-else-if="visibleTxns.length === 0" class="empty-wrap">
      <EmptyState emoji="📭" title="暂无流水" :desc="emptyText" compact />
    </view>

    <!-- 按日期分组的流水 -->
    <view v-else class="group-list">
      <view v-for="group in groups" :key="group.day" class="day-group">
        <text class="day-title">{{ group.title }}</text>

        <view class="day-card">
          <wd-swipe-action
            v-for="txn in group.list"
            :key="txn.id"
            v-model="swipeStates[txn.id]"
            :disabled="selectMode"
            class="txn-swipe"
          >
          <view
            class="txn-item"
            @click="onRowClick(txn)"
            @touchstart="onRowTouchStart(txn, $event)"
            @touchmove="onRowTouchMove($event)"
            @touchend="onRowTouchEnd"
            @touchcancel="onRowTouchEnd"
          >
            <!-- 多选勾选框：只在多选模式出现，与首页/全部交易同一套样式 -->
            <view v-if="selectMode" class="row-check" :class="{ on: isSelected(txn.id) }">
              <text v-if="isSelected(txn.id)" class="row-check-tick">✓</text>
            </view>

            <!-- 分类图标（无底色，直接显示联网 emoji 图片） -->
            <TxnIcon
              :icon="txn.category_icon"
              :name="txn.category_name"
              :color="txn.category_color"
              :symbol="txn.type === 'transfer' ? '⇄' : ''"
            />

            <!-- 名称 + 副标题（时间 / 账户 / 备注） -->
            <view class="txn-info">
              <view class="txn-name-row">
                <text class="txn-name ellipsis">{{ txnTitle(txn) }}</text>
              </view>
              <!-- 徽标：周期 / 组合账户 / 标签，统一描边胶囊，全部跟在分类名下面 -->
              <view v-if="txnBadges(txn).length" class="txn-tag-list">
                <text
                  v-for="t in txnBadges(txn)"
                  :key="t.key"
                  class="txn-tag"
                  :style="{ backgroundColor: t.bg, color: t.color, borderColor: t.border }"
                >{{ t.name }}</text>
              </view>
              <text class="txn-sub ellipsis">{{ txnSub(txn) }}</text>
            </view>

            <!-- 金额：符号与颜色全部交给 MoneyText 的统一规则
                 （支出 -、收入 +、转账浅灰、0 无符号无色） -->
            <view class="txn-amount">
              <MoneyText
                :cents="amountCents(txn)"
                :type="amountType(txn)"
                :sign="amountSign(txn)"
                :size="28"
                :weight="500"
                :color="amountColor(txn)"
              />
              <!-- 金额下方：账户余额快照（直接改余额不改写历史） -->
              <text v-if="balanceLabel(txn)" class="txn-balance">{{ balanceLabel(txn) }}</text>
            </view>
          </view>

            <template #right>
              <TxnSwipeActions
                @edit="onSwipeEdit(txn)"
                @tag="onSwipeTag(txn)"
                @delete="onSwipeDelete(txn)"
              />
            </template>
          </wd-swipe-action>
        </view>
      </view>

      <!--
        ★ 底部「查看全部」按钮（本轮新增）★
          用户原话：「分类详情、周期、预算、标签四个页面下方显示的流水
          划底部时显示查看更多的按钮，样式居中，
          参考首页智能助手的按钮样式，点击进入全部交易界面（附带筛选条件）」。

          样式直接复用 components/HeaderAction.vue —— 首页那个「智能助手」
          按钮就是它，所以这里「参考」等于「就是同一个组件」，
          圆角 / padding / 字号 / 主题色文字天生一致，不用再维护第二份。
          水平居中靠外层 .footer-more 的 justify-content:center。
      -->
      <view v-if="showFooterMore && hasMoreThanShown" class="footer-more">
        <HeaderAction @action-click="onMore">查看全部 ›</HeaderAction>
      </view>
    </view>

    <!-- 多选批量操作条：与首页/全部交易共用同一个组件 -->
    <TxnBatchBar
      v-if="selectMode"
      @delete="onBatchDelete"
      @tag="openBatchTag"
      @exclude-budget="onBatchExcludeBudget"
      @pending-reimburse="onBatchPendingReimburse"
    />

    <!-- 标签编辑：批量时预选共有标签，单笔时回显这笔自己的标签 -->
    <TxnTagSheet
      v-model="showTagSheet"
      :tags="tags"
      :selected-ids="tagSheetIds"
      :title="tagSheetTitle"
      @picked="onTagSheetPicked"
      @tag-created="onTagCreated"
    />

    <!-- 详情页流水右滑「编辑」：复用记账面板 -->
    <TxnPanel
      v-model="showTxnPanel"
      :editing="editingTxn"
      @saved="onTxnPanelSaved"
    />
  </view>
</template>

<script>
/**
 * 最近流水 —— 可复用的「按日期分组的交易列表」
 *
 * ★ 为什么单独抽出来 ★
 *   账户 / 分类 / 标签 / 预算 / 周期这 5 个详情页都需要同一块
 *   「最近流水 + 右上角全部 ›」，结构完全一样，只是筛选条件不同。
 *   抽出来以后，5 个详情页只管给数据，列表本身的样式只维护一份。
 *
 * ★ 展示规则 ★
 *   1. 按日期分组，组标题用 utils/date.js 的 formatDayHeader
 *      （返回「10月28日 周二」，今天/昨天/前天会带相对前缀）
 *   2. 总共显示 limit 条「交易」（不是 limit 个分组）
 *   3. 点某条交易 -> /pages/txn/detail?id=xxx
 *   4. 右上角「全部 ›」-> 抛 more 事件，由页面决定跳哪里
 */
import { computed, ref, reactive, onMounted, onUnmounted, watch } from 'vue'
import MoneyText from '@/components/MoneyText.vue'
import EmptyState from '@/components/EmptyState.vue'
import HeaderAction from '@/components/HeaderAction.vue'
import TxnIcon from '@/components/TxnIcon.vue'
import TxnBatchBar from '@/components/TxnBatchBar.vue'
import TxnTagSheet from '@/components/TxnTagSheet.vue'
import TxnSwipeActions from '@/components/TxnSwipeActions.vue'
import TxnPanel from '@/components/TxnPanel.vue'
import { formatDayHeader, formatTime } from '@/utils/date.js'
import { listTags } from '@/api/tag.js'
import { isLoanPersonCategory } from '@/api/loan.js'
import { buildTxnBadges } from '@/utils/txnBadges.js'
import { formatTxnBalance } from '@/utils/money.js'
import { commonTagIds, tagDiff } from '@/utils/tagIntersect.js'
import { createRowPressController } from '@/utils/rowPress.js'
import { pushLayer } from '@/utils/layerStack.js'
import { bindSwipeAutoClose, closeOpenSwipes } from '@/utils/swipeState.js'
import { confirmDialog, alertDialog } from '@/utils/dialog.js'
import {
  batchDeleteTransactions,
  batchSetTxnTags,
  batchSetExcludeFlags,
  deleteTransaction
} from '@/api/transaction.js'
import { batchSetPendingReimburse } from '@/api/reimburse.js'
import { useSettingStore } from '@/stores/setting.js'

export default {
  name: 'RecentTxnList',
  components: { MoneyText, EmptyState, HeaderAction, TxnIcon, TxnBatchBar, TxnTagSheet, TxnSwipeActions, TxnPanel },
  props: {
    /** 交易列表（已按时间倒序） */
    txns: { type: Array, default: () => [] },
    /** 加载中 */
    loading: { type: Boolean, default: false },
    /** 空态文案 */
    emptyText: { type: String, default: '这里还没有交易记录' },
    /** 是否显示右上角「全部 ›」 */
    showMore: { type: Boolean, default: false },
    /**
     * 是否在列表底部再放一个居中的「查看全部 ›」按钮
     *
     * ★ 和 showMore 是两个开关，互不影响 ★
     *   showMore        右上角那个小字「全部 ›」（详情页一直在用）
     *   showFooterMore  列表划到底时那个居中按钮（本轮新增）
     *   用户要的是后者 —— 「下方显示的流水划底部时显示查看更多的按钮」。
     *   两个都开着不冲突：一个在头、一个在尾，滑到底正好接上。
     *
     *   样式复用 HeaderAction（首页「智能助手」那个胶囊），
     *   所以四个详情页的按钮长得完全一样。
     */
    showFooterMore: { type: Boolean, default: false },
    /**
     * 这条流水线**一共**多少笔（真实总数，不是手里这一批的条数）
     *
     * ★ 为什么必须要它（校对时发现的坑）★
     *   页面是按 limit: 50 去查的 —— 拿到 50 条并不能说明「一共就 50 条」，
     *   也可能一共 500 条。只看「传进来的数组长度」永远等于显示长度，
     *   底部「查看全部」就永远不出现，等于没做。
     *
     *   各详情页本来就有总笔数（标签/分类的 totalStats.count、
     *   预算的本月笔数、周期的累计笔数），直接传进来即可，不用额外查库。
     *   不传（0）则退化成「手里的条数 > 显示的条数」——
     *   那种情况下至少不会误显示。
     */
    totalCount: { type: Number, default: 0 },
    /** 区块标题 */
    title: { type: String, default: '最近流水' },
    /** 最多显示多少条交易（不是多少个分组） */
    limit: { type: Number, default: 50 },
    /**
     * 当前视角账户 id
     *
     * 给了它，转账的方向才能算清楚：
     *   转出 = 负数（-），转入 = 正数（+）。
     * 不给则转账不显示正负号（用中性色）。
     */
    accountId: { type: String, default: '' },
  },
  emits: ['more', 'changed'],
  setup(props, { emit }) {
    const settingStore = useSettingStore()
    const primaryColor = computed(() => settingStore.primaryColor)
    /** 组合账户徽标的固定颜色（独立标记，不是标签色） */
    /** 截断到 limit 条 */
    const visibleTxns = computed(() => (props.txns || []).slice(0, props.limit))

    /**
     * 流水是不是「没显示完」
     *
     * ★ 只有没显示完才显示底部「查看全部」（用户要求）★
     *   用户原话：「只有没显示完全才显示查看全部，
     *   如果记录全部显示出了就不要显示查看全部了」。
     *
     * ★ 判断顺序 ★
     *   1. 页面给了 totalCount（真实总笔数）→ 用它和显示条数比
     *   2. 没给 → 退化成「手里的条数 > 显示的条数」
     *
     * ★ 为什么必须让页面把总笔数传进来 ★
     *   页面是按 limit: 50 去查的，拿到 50 条并不代表一共就 50 条 ——
     *   可能一共 500 条。只看「传进来的数组长度」永远等于显示长度，
     *   按钮就永远不出现（这是校对时发现的坑）。
     *   各详情页本来就有总笔数（标签/分类的 totalStats.count、
     *   预算的本月笔数、周期的累计笔数），直接传进来即可，不用额外查库。
     */
    const hasMoreThanShown = computed(() => {
      const total = Number(props.totalCount) || 0
      if (total > 0) return total > visibleTxns.value.length
      // 兜底：页面没给总数时，只能看手里这一批是不是被截断了
      return (props.txns || []).length > visibleTxns.value.length
    })

    /**
     * 按日期分组
     *
     * 交易本身已经是按时间倒序的（接口 ORDER BY occurred_at DESC），
     * 所以只要按 occurred_day 归组，组内顺序天然就是对的。
     */
    const groups = computed(() => {
      const map = new Map()
      for (const txn of visibleTxns.value) {
        const day = txn.occurred_day || ''
        if (!map.has(day)) {
          map.set(day, { day, title: day ? formatDayHeader(day) : '', list: [] })
        }
        map.get(day).list.push(txn)
      }
      return Array.from(map.values())
    })

    /* ------------------------------------------------------ 标签 */

    /**
     * 标签表缓存。
     *
     * ★ 为什么要在这里自己读 ★
     *   交易行只存 tag_ids，要显示「名字 + 自己的颜色」必须反查标签表。
     *   首页和全部交易页各自都做了这件事，这个公共列表组件之前缺了，
     *   所以详情页的最近流水一直看不到标签。
     *
     * ★ 只读一次 ★
     *   标签是低频变更的小表，组件挂载时读一次即可；
     *   流水刷新（props.txns 变化）不需要重读标签。
     */
    const tags = ref([])
    /** 每行右滑展开状态（与首页 / 全部交易页同一套） */
    const swipeStates = reactive({})

    /*
     * 点击页面任意位置都收起右滑。
     * 用 document 捕获阶段监听，连 @click.stop 的按钮也能覆盖；
     * 0ms 延迟让按钮自己的点击逻辑先跑完，再统一收起。
     */
    let swipeAutoCloseUnreg = null
    onMounted(() => {
      swipeAutoCloseUnreg = bindSwipeAutoClose(swipeStates)
    })
    onUnmounted(() => {
      if (swipeAutoCloseUnreg) {
        swipeAutoCloseUnreg()
        swipeAutoCloseUnreg = null
      }
    })
    /** 详情页没有自己的 onBackPress 状态管理，组件自己登记到弹层栈 */
    let swipeLayerUnreg = null
    watch(
      swipeStates,
      () => {
        const open = Object.keys(swipeStates).some((k) => {
          const v = swipeStates[k]
          return v && v !== 'close'
        })
        if (open && !swipeLayerUnreg) {
          swipeLayerUnreg = pushLayer(() => closeOpenSwipes(swipeStates), 'recentTxnSwipe')
        } else if (!open && swipeLayerUnreg) {
          swipeLayerUnreg()
          swipeLayerUnreg = null
        }
      },
      { deep: true }
    )
    /** 单笔编辑：记账面板 */
    const showTxnPanel = ref(false)
    const editingTxn = ref(null)

    async function loadTags() {
      try {
        tags.value = await listTags()
      } catch (e) {
        tags.value = []
      }
    }

    onMounted(loadTags)
    // 标签在别处被改动后回到本页（如标签管理），重新进来时补一次
    watch(() => props.txns, () => {
      if (tags.value.length === 0) loadTags()
    })

    /** id -> { name, color } 映射 */
    const tagNameMap = computed(() => {
      const m = {}
      for (const t of tags.value) m[t.id] = { name: t.name, color: t.color || '' }
      return m
    })

    /**
     * 一笔交易的「徽标」集合：周期 / 组合账户 / 用户标签，按固定顺序。
     * 样式统一描边胶囊（见 .txn-tag），全部跟在分类名下面。
     */
    /**
     * 一笔交易的徽标集合
     *
     * ★ 顺序唯一来源：utils/txnBadges.js（用户第 1 条）★
     *   用户标签 > 人员名称 > 待报销/已报销 > 周期 > 组合账户 > 不计收支
     */
    function txnBadges(txn) {
      return buildTxnBadges(txn, {
        primaryColor: primaryColor.value,
        tagMap: tagNameMap.value
      })
    }

    /* ------------------------------------------------------ 展示内容 */

    /** 标题（分类名 / 转账对象） */
    function txnTitle(txn) {
      if (txn.type === 'transfer') {
        // ★ 账户被删除后 account_name 为空 —— 显示「无账户」而不是 '-' ★
        if (props.accountId) {
          return txn.account_id === props.accountId
            ? `转出至 ${txn.to_account_name || '无账户'}`
            : `来自 ${txn.account_name || '无账户'}`
        }
        return txn.to_account_name ? `转出至 ${txn.to_account_name}` : '转账'
      }
      return txn.category_name || '未分类'
    }

    /** 副标题：时间 · 账户 · 备注 */
    function txnSub(txn) {
      const parts = []
      if (txn.occurred_at) parts.push(formatTime(txn.occurred_at))
      // ★ 账户被删除后 account_name 为空 —— 显示「无账户」 ★
      if (txn.type === 'transfer') {
        parts.push(txn.to_account_name ? `转出至 ${txn.to_account_name}` : '转账')
      } else {
        parts.push(txn.account_name || '无账户')
      }
      /*
       * ★ 人员类流水的 note 不再重复出现在副标题 ★
       *   它已经在上面作为胶囊显示了，这里再来一遍就是同一个名字出现两次。
       */
      if (txn.note && !isLoanPersonCategory(txn.category_name)) parts.push(txn.note)
      return parts.join(' · ')
    }

    /** 金额（含符号）：转账按当前账户的视角算方向 */
    function amountCents(txn) {
      if (txn.type === 'transfer' && props.accountId) {
        return txn.account_id === props.accountId
          ? -Math.abs(txn.amount_cents)
          : Math.abs(txn.amount_cents)
      }
      return txn.amount_cents
    }

    /**
     * 传给 MoneyText 的 type（决定 +/- 号）。
     *
     * ★ 转账一律返回 'transfer' ★
     *   即便在账户视角下（知道转出/转入方向），也保持 transfer：
     *   符号按方向在 amountCents 里已经算好（负/正），
     *   而配色要的是「转账统一浅灰」，不能因为方向被染成红或绿。
     *   以前这里在账户视角下返回 expense/income，转账就被着色了，
     *   和用户要求的「转账用浅灰」冲突。
     */
    function amountType(txn) {
      if (txn.type === 'transfer') return 'transfer'
      return txn.type
    }

    /**
     * 转账在账户视角下是否需要显示正负号。
     *
     * ★ 为什么单独一个开关 ★
     *   type='transfer' 时 MoneyText 默认不加符号（转账本来不算收支），
     *   但在某个账户的流水里，「转出」和「转入」必须能一眼分清，
     *   所以有账户视角时强制显示符号（负 = 转出，正 = 转入）。
     *   非转账的情况货币符号交给 type 决定，这里一律 false。
     */
    function amountSign(txn) {
      return !!(txn.type === 'transfer' && props.accountId)
    }

    /**
     * 金额颜色。
     *
     * ★ 全部交给 MoneyText 的统一规则 ★
     *   支出无色 / 收入绿色 / 0 无色 / 转账浅灰。
     *   以前这里对转账写死了 var(--app-text-2)，
     *   和别处的浅灰不是一个色值，暗色下也不一致；
     *   现在统一走 variant 的 muted 语义（--app-muted）。
     */
    function amountColor() {
      return 'auto'
    }

    /**
     * 余额小字：老数据没有快照时返回空串，模板 v-if 隐藏。
     *
     * ★ 传 props.accountId 是必须的 ★
     *   账户详情里一笔转账只出现一次（转出或转入），
     *   要按当前账户视角取「自己那一端」的余额；
     *   其他详情页（标签 / 分类 / 预算 / 周期）没有账户视角，
     *   转账仍然显示「转出后 → 转入后」。
     */
    function balanceLabel(txn) {
      return formatTxnBalance(txn, props.accountId)
    }

    /* ------------------------------------------------------ 交互 */

    function goDetail(id) {
      uni.navigateTo({ url: `/pages/txn/detail?id=${id}` })
    }

    function onMore() {
      emit('more')
    }

    /* ------------------------------------------------------ 多选 */

    /**
     * 详情页的最近流水也要支持多选批量操作。
     *
     * ★ 为什么做在这个组件里 ★
     *   账户 / 分类 / 标签 / 预算 / 周期 5 个详情页共用本组件，
     *   在这里实现一次，5 个页面同时具备；页面不用各写一份。
     *
     * ★ 交互与首页 / 全部交易一致 ★
     *   长按进入多选（utils/rowPress.js 同一个手势闸门），
     *   多选时点击行 = 勾选/取消，非多选时点击 = 进详情。
     *   底部操作条复用 TxnBatchBar，四个动作完全相同。
     */
    const selectMode = ref(false)
    const selectedIds = ref([])
    const batchBusy = ref(false)

    function isSelected(id) {
      return selectedIds.value.includes(id)
    }

    function enterSelect(txn) {
      if (selectMode.value) return
      selectMode.value = true
      selectedIds.value = [txn.id]
      /*
       * ★ 登记到弹层栈 ★
       *   详情页的 onBackPress 会调 handleBackPress()：
       *   多选时右滑返回 / 返回键先退出多选，而不是退出整个详情页。
       */
      if (!unregSelectLayer) {
        unregSelectLayer = pushLayer(() => exitSelect(), 'recentSelect')
      }
    }

    function exitSelect() {
      selectMode.value = false
      selectedIds.value = []
      if (unregSelectLayer) {
        unregSelectLayer()
        unregSelectLayer = null
      }
    }

    let unregSelectLayer = null

    function toggleSelect(id) {
      const list = selectedIds.value.slice()
      const i = list.indexOf(id)
      if (i >= 0) list.splice(i, 1)
      else list.push(id)
      selectedIds.value = list
      if (list.length === 0) selectMode.value = false
    }

    /** 行点击：多选时切换勾选，否则进详情 */
    function onRowClick(txn) {
      if (rowPress.clickBlocked()) return
      if (selectMode.value) {
        toggleSelect(txn.id)
        return
      }
      goDetail(txn.id)
    }

    const rowPress = createRowPressController({ onLongPress: enterSelect })
    const onRowTouchStart = (txn, e) => rowPress.onTouchStart(txn, e)
    const onRowTouchMove = (e) => rowPress.onTouchMove(e)
    const onRowTouchEnd = () => rowPress.onTouchEnd()

    onUnmounted(() => {
      rowPress.dispose()
      // 页面卸载时把多选登记 / 右滑登记从弹层栈摘掉，避免影响下一层
      if (unregSelectLayer) {
        unregSelectLayer()
        unregSelectLayer = null
      }
      if (swipeLayerUnreg) {
        swipeLayerUnreg()
        swipeLayerUnreg = null
      }
    })

    /** 当前选中的流水对象 */
    function pickedTxns() {
      const ids = new Set(selectedIds.value)
      return visibleTxns.value.filter((t) => ids.has(t.id))
    }

    /** 批量操作后：退出多选并要求页面重查（数据源在页面里） */
    function finishBatch() {
      exitSelect()
      emit('changed')
    }

    async function onBatchDelete() {
      if (batchBusy.value) return
      const ids = selectedIds.value.slice()
      if (ids.length === 0) return
      const ok = await confirmDialog({
        title: `删除这 ${ids.length} 笔流水？`,
        content: '删除后会同步修正账户余额',
        confirmText: '删除',
        danger: true
      })
      if (!ok) return
      batchBusy.value = true
      try {
        const r = await batchDeleteTransactions(ids)
        uni.showToast({
          title: r.failed > 0 ? `已删 ${r.deleted} 笔，${r.failed} 笔失败` : `已删除 ${r.deleted} 笔`,
          icon: 'none'
        })
        finishBatch()
      } catch (e) {
        await alertDialog({ title: '删除失败', content: e.message })
      } finally {
        batchBusy.value = false
      }
    }

    async function onBatchExcludeBudget() {
      if (batchBusy.value) return
      const picked = pickedTxns()
      if (picked.length === 0) return
      const allExcluded = picked.every((t) => Number(t.exclude_from_budget) === 1)
      const next = !allExcluded
      batchBusy.value = true
      try {
        await batchSetExcludeFlags(selectedIds.value.slice(), { budget: next })
        uni.showToast({ title: next ? '已设为不计预算' : '已取消不计预算', icon: 'none' })
        emit('changed')
        // 不退出多选：用户很可能还要接着标另一个标记
      } catch (e) {
        await alertDialog({ title: '批量设置失败', content: e.message })
      } finally {
        batchBusy.value = false
      }
    }

    async function onBatchPendingReimburse() {
      if (batchBusy.value) return
      const picked = pickedTxns()
      if (picked.length === 0) return
      const allPending = picked.every((t) => Number(t.reimburse_status) === 1)
      const next = !allPending
      batchBusy.value = true
      try {
        const r = await batchSetPendingReimburse(selectedIds.value.slice(), next)
        if (r.changed === 0) {
          uni.showToast({ title: '所选的流水都不能报销', icon: 'none' })
        } else if (r.skipped > 0) {
          uni.showToast({
            title: next
              ? `已标 ${r.changed} 笔，${r.skipped} 笔不支持报销`
              : `已取消 ${r.changed} 笔，${r.skipped} 笔跳过`,
            icon: 'none'
          })
        } else {
          uni.showToast({
            title: next ? `已标为待报销 ${r.changed} 笔` : `已取消待报销 ${r.changed} 笔`,
            icon: 'none'
          })
        }
        emit('changed')
      } catch (e) {
        await alertDialog({ title: '批量设置失败', content: e.message })
      } finally {
        batchBusy.value = false
      }
    }

    /* ------------------------------------------------------ 批量 / 单笔标签 */

    const showTagSheet = ref(false)
    /** 打开面板时的共有标签；提交时按差异增删 */
    const tagSheetCommon = ref([])
    const tagSheetIds = ref([])
    /** 这次标签修改作用于哪些流水（批量多笔 / 单笔一条） */
    const tagSheetTargetIds = ref([])
    const tagSheetTitle = ref('批量编辑标签')

    function openBatchTag() {
      if (selectedIds.value.length === 0) return
      tagSheetTargetIds.value = selectedIds.value.slice()
      tagSheetCommon.value = commonTagIds(pickedTxns())
      tagSheetIds.value = tagSheetCommon.value.slice()
      tagSheetTitle.value = '批量编辑标签'
      showTagSheet.value = true
    }

    /** 右滑单笔「标签」：回显这笔自己的标签 */
    function onSwipeTag(txn) {
      if (selectMode.value) return
      swipeStates[txn.id] = 'close'
      tagSheetTargetIds.value = [txn.id]
      tagSheetCommon.value = Array.isArray(txn.tag_ids) ? txn.tag_ids.slice() : []
      tagSheetIds.value = tagSheetCommon.value.slice()
      tagSheetTitle.value = '编辑标签'
      showTagSheet.value = true
    }

    async function onTagSheetPicked(ids) {
      showTagSheet.value = false
      const targets = tagSheetTargetIds.value.slice()
      if (targets.length === 0) return
      const { added, removed } = tagDiff(tagSheetCommon.value, ids)
      if (added.length === 0 && removed.length === 0) {
        uni.showToast({ title: '没有变化', icon: 'none' })
        return
      }
      try {
        if (added.length > 0) {
          await batchSetTxnTags(targets, added, 'add')
        }
        if (removed.length > 0) {
          await batchSetTxnTags(targets, removed, 'remove')
        }
        uni.showToast({ title: '标签已更新', icon: 'none' })
        emit('changed')
      } catch (e) {
        await alertDialog({ title: '保存标签失败', content: e.message })
      }
    }

    /** 面板里新建标签后，刷新本组件的标签缓存（徽标要用） */
    async function onTagCreated() {
      await loadTags()
    }

    /* ------------------------------------------------------ 单笔右滑操作 */

    /** 右滑「编辑」：复用记账面板编辑这笔流水 */
    function onSwipeEdit(txn) {
      if (selectMode.value) return
      swipeStates[txn.id] = 'close'
      editingTxn.value = txn
      showTxnPanel.value = true
    }

    /** 右滑「删除」：确认后删除，父页面通过 changed 刷新汇总 */
    async function onSwipeDelete(txn) {
      if (selectMode.value) return
      // 点删除立即收起右滑，再弹确认框
      swipeStates[txn.id] = 'close'
      const ok = await confirmDialog({
        title: '删除这笔流水？',
        content: '删除后会同步修正账户余额，此操作不可撤销。',
        confirmText: '删除',
        danger: true
      })
      if (!ok) return
      try {
        await deleteTransaction(txn.id)
        uni.showToast({ title: '已删除', icon: 'success' })
        emit('changed')
      } catch (e) {
        await alertDialog({ title: '删除失败', content: e.message })
      }
    }

    function onTxnPanelSaved() {
      showTxnPanel.value = false
      editingTxn.value = null
      emit('changed')
    }

    return {
      visibleTxns, groups, hasMoreThanShown, tags,
      txnTitle, txnSub, txnBadges, amountCents, amountType, amountSign, amountColor,
      balanceLabel,
      goDetail, onMore,
      // 多选
      selectMode, selectedIds, isSelected, exitSelect, onRowClick,
      onRowTouchStart, onRowTouchMove, onRowTouchEnd,
      onBatchDelete, onBatchExcludeBudget, onBatchPendingReimburse,
      swipeStates, showTxnPanel, editingTxn,
      onSwipeEdit, onSwipeTag, onSwipeDelete, onTxnPanelSaved,
      showTagSheet, tagSheetIds, tagSheetTitle, openBatchTag, onTagSheetPicked, onTagCreated
    }
  }
}
</script>

<style scoped>
/* 区块标题 */
.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 32rpx;
  margin-bottom: 12rpx;
  padding: 0 4rpx;
}

.section-title {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--app-text);
}

.section-more {
  font-size: 24rpx;
  color: var(--app-text-3);
}

/* 加载中 / 空态 */
.state-wrap {
  background-color: var(--app-card);
  border-radius: 20rpx;
  padding: 48rpx 0;
  text-align: center;
}

.state-text {
  font-size: 26rpx;
  color: var(--app-text-3);
}

.empty-wrap {
  background-color: var(--app-card);
  border-radius: 20rpx;
}

/* 日期分组 */
.group-list {
  display: flex;
  flex-direction: column;
  gap: 20rpx;
}

.day-title {
  font-size: 22rpx;
  color: var(--app-text-3);
  padding: 0 4rpx 10rpx;
  display: block;
}

.day-card {
  background-color: var(--app-card);
  border-radius: 20rpx;
  overflow: hidden;
}

/* 每行独立右滑；最后一行的分隔线由 wrapper 的 last-child 判定 */
.txn-swipe {
  background-color: var(--app-card);
}

.txn-swipe:last-child .txn-item::after {
  display: none;
}

/*
 * ★ 行高收紧（用户本轮第 2 条）★
 *   这个组件被账户/分类/标签/预算/周期 5 个详情页共用，
 *   改一处五个页面同步变紧凑。
 *   数值与首页 / 全部交易页一致。
 */
/*
 * ★ 分隔线用 1px，不用 1rpx（用户反馈：暗色下有的线显示不出来）★
 *   1rpx ≈ 0.5 CSS px，底边落在物理像素缝里时会被抗锯齿摊薄；
 *   行高随徽标 / 副标题行数变化，每条线的落点不同，于是同一列表里
 *   「有的线有、有的线没有」。1px 对齐整数像素，渲染稳定。
 */
.txn-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 18rpx 24rpx;
}

/*
 * 分隔线：与首页 / 全部交易页同一套（内缩 24rpx + 淡色专用 token）
 *
 * ★ 为什么不再用 border-bottom ★
 *   整行通到底的线在长列表里密度太高，比内容还抢眼；
 *   内缩后端点落在卡片留白里，才是「卡片内部的分隔」。
 *   1px 而不是 1rpx：0.5px 骑在物理像素缝里会被摊薄，
 *   暗色下偶发整条消失（之前修过一次，这里沿用）。
 */
.txn-item::after {
  content: '';
  position: absolute;
  left: 24rpx;
  right: 24rpx;
  bottom: 0;
  height: 1px;
  background-color: var(--app-divider);
  pointer-events: none;
}

.txn-item:last-child::after {
  display: none;
}

.txn-balance {
  font-size: 20rpx;
  color: var(--app-text-3);
  font-variant-numeric: tabular-nums;
  /* 转账的「¥A → ¥B」必须整行显示，断在箭头中间会读成两个数 */
  white-space: nowrap;
}

/* 金额列：大金额 + 小灰字余额 */
.txn-amount {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4rpx;
  flex-shrink: 0;
}

/* 多选勾选框，与首页 / 全部交易同一套 */
.row-check {
  width: 40rpx;
  height: 40rpx;
  border-radius: 50%;
  border: 2rpx solid var(--app-line);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.row-check.on {
  border-color: var(--app-primary);
  background-color: var(--app-primary);
}

.row-check-tick {
  font-size: 24rpx;
  color: #ffffff;
  line-height: 1;
}

/* 名称与副标题 */
.txn-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4rpx;
  min-width: 0;
}

.txn-name-row {
  display: flex;
  align-items: center;
  gap: 10rpx;
  min-width: 0;
}

.txn-name {
  font-size: 26rpx;
  color: var(--app-text);
}

/**
 * 徽标：周期 / 组合账户 / 标签统一成同一种「描边胶囊」。
 * 颜色、内容可不同，但边框描边、圆角、字号、内边距一致。
 * color / background-color / border-color 由模板内联覆盖（见 txnBadges）。
 * 这里只是「标签没设颜色」时的中性灰兜底。
 */
.txn-tag-list {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6rpx;
  min-width: 0;
}

.txn-tag {
  flex-shrink: 0;
  font-size: 18rpx;
  line-height: 1;
  padding: 4rpx 10rpx;
  border-radius: 8rpx;
  color: var(--app-text-2);
  background-color: var(--app-card-2);
  border: 1rpx solid var(--app-text-3);
  font-weight: 500;
}

.txn-sub {
  font-size: 20rpx;
  color: var(--app-text-3);
}

/*
 * 列表底部的「查看全部 ›」
 *
 * ★ 居中 ★
 *   用户要求「样式居中」。HeaderAction 自己是 flex-shrink:0、
 *   宽度按内容算，所以由外层容器把它摆到中间。
 *   上下留白和上面卡片的间距同一档（20rpx），视觉上属于列表的一部分。
 *
 * ★ 为什么不做成撑满整行的按钮 ★
 *   首页「智能助手」就是个小胶囊，这里照抄同一个观感；
 *   撑满整行会显得像另一张卡片，和上面的流水卡片抢层级。
 */
.footer-more {
  display: flex;
  justify-content: center;
  padding: 28rpx 0 8rpx;
}
</style>
