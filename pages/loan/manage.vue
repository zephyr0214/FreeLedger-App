<template>
  <view class="app-page" :class="settingStore.wotClass" :style="pageStyle">
    <!--
      标题随类型变化：借出管理 / 借入管理

      ★ 右上角快捷记账（用户本轮要求）★
        借出页 → 「借款收回」，借入页 → 「借款归还」，
        点开直接落在对应分类的记账面板，用户只需填人员和金额。
        样式复用首页「智能助手」的 HeaderAction 胶囊。
    -->
    <PageNav :title="pageTitle" @back="goBack">
      <template #right>
        <HeaderAction @action-click="openBackPanel">
          {{ isIncome ? '借款归还' : '借款收回' }}
        </HeaderAction>
      </template>
    </PageNav>

    <scroll-view class="page-scroll" scroll-y>
      <!--
        汇总卡：只保留「现在还有多少钱在外面」这一个结论

        ★ 为什么不再显示「累计借出 / 借款收回 / 累计笔数」★
          那三项是「全部流水」视角的指标，而这页是按人看账：
          用户真正要的是「还有多少人没还清、一共多少钱」。
          累计数在统计页和交易列表里都能看到，重复三行只是噪音。
      -->
      <view class="summary-card">
        <view class="summary-head">
          <DetailSummaryIcon :icon="headIcon" :color="accentColor" />
          <view class="summary-info">
            <text class="summary-name">{{ currentLabel }}</text>
            <text class="summary-type">{{ directionText }}</text>
          </view>
        </view>

        <MoneyText :cents="openTotal" :type="loanType" :size="64" :weight="600" />

        <view class="summary-rows">
          <view class="summary-row">
            <text class="summary-row-label">未结清人数</text>
            <text class="summary-row-value">{{ openCount }} 人</text>
          </view>
          <view class="summary-row">
            <text class="summary-row-label">已结清人数</text>
            <text class="summary-row-value">{{ settledCount }} 人</text>
          </view>
        </view>
      </view>

      <!--
        未结清 / 已结清

        ★ 复用全局分段切换（App.vue 的 .seg-toggle）★
          用户要求「复用年月日和自定义的 tab 切换组件」——
          就是筛选条上那套 `.seg-toggle` + `.seg-item`，
          不另写一套 tab，否则同一批控件在 App 里会有三种长相。
      -->
      <view class="seg-toggle seg-toggle--block status-toggle">
        <text
          v-for="s in statusTabs"
          :key="s.key"
          class="seg-item"
          :class="{ active: status === s.key }"
          @click="switchStatus(s.key)"
        >{{ s.name }}（{{ s.key === 'open' ? openCount : settledCount }}）</text>
      </view>

      <!-- 空态 -->
      <view v-if="!loading && groups.length === 0" class="empty-wrap">
        <EmptyState :emoji="headEmoji" :title="emptyTitle" :desc="emptyDesc" />
      </view>

      <!--
        人员分组列表

        ★ 形制照「按日期分组的流水列表」来（用户要求）★
          以前是「一张卡片 + 点开弹层看明细」，用户说不是他要的样子。
          现在每组就是：
            组头：人名 + 待归还/多归还金额 + 一个按钮
            组内：这个人的每一笔流水，直接铺在下面
          这样「谁、欠多少、怎么欠的」在同一屏看完，不用再点开。

        ★ v1.23：组内按「结清批次」分段 ★
          同一个人结清过又新借时，历史已结清的流水不能和现在的欠款
          混在一起平铺（用户要求「自动折叠之前已结清的流水，可展开」）。
          分段（余额何时回到 0）全部由 api/loan.js 的 splitLoanEpisodes 算好，
          页面只做展示，不在这边再推一遍余额 —— 公式只能有一份。
      -->
      <view v-else class="group-list">
        <view v-for="g in groups" :key="g.person" class="person-group">
          <!-- 组头 -->
          <view class="group-head">
            <view class="group-head-left">
              <view class="person-avatar" :style="{ backgroundColor: accentColor + '22' }">
                <text class="person-avatar-text" :style="{ color: accentColor }">{{ avatarText(g.person) }}</text>
              </view>
              <view class="person-meta">
                <text class="person-name ellipsis">{{ g.person }}</text>
                <text v-if="personSub(g)" class="person-sub ellipsis">{{ personSub(g) }}</text>
              </view>
            </view>

            <view class="group-head-right">
              <view class="balance-row">
                <text v-if="!g.settled" class="person-balance-label">{{ balanceLabel(g) }}</text>
                <text
                  class="person-balance"
                  :style="{ color: balanceColor(g) }"
                >{{ balanceText(g) }}</text>
              </view>

              <!-- 已结清：大字下方只显示最近结清日期 -->
              <text
                v-if="g.settled && g.lastClosingDay"
                class="person-settled-date"
              >{{ g.lastClosingDay }}</text>

              <!--
                ★ 未结清人员的两个操作 ★
                  手动结清：把差额记为坏账 / 利息（原有逻辑）
                  借款收回 / 归还：打开记账面板，预填未结清金额、人员和默认账户
                ★ 已结清人员不显示任何操作 ★
                  折叠起来的已结清条目也不包 swipe，避免对已平账的账再记一笔。
              -->
              <view v-if="!g.settled" class="person-actions">
                <text
                  class="settle-btn"
                  :style="{ borderColor: accentColor, color: accentColor }"
                  @click.stop="onSettle(g)"
                >手动结清</text>
                <text
                  class="quick-back-btn"
                  :style="{ backgroundColor: accentColor }"
                  @click.stop="openBackPanelFor(g)"
                >{{ isIncome ? '借款归还' : '借款收回' }}</text>
              </view>
            </view>
          </view>

          <!--
            组内流水：按结清批次分段

            ★ 段内顺序与交易列表一致 ★
              切批次必须按时间正序走（余额何时回 0），所以
              splitLoanEpisodes 每段给的都是正序；页面从上往下要
              「最近的在前」，所以段内用 episodeTxns(ep) 取倒序副本。

            ★ 折叠 / 分割标注的规则在 api/loan.js 的 buildLoanEpisodeView 里 ★
              哪一段默认折叠、分割线画在哪一段前面、哪一段能收起，
              全都只是纯判断、不依赖 DOM，放在 api 层可以直接单测
              （node 跑不了 .vue）。页面只提供两样东西：
              当前 tab（决定默认规则）和「用户手动展开过哪些段」。
          -->
          <view class="group-txns">
            <!--
              ★ skip 的段完全不渲染（用户本轮第 5 条）★
                未结清 tab 里所有已结清段合成一个折叠组，
                只在第一段位置放一条折叠条，其余段 skip=true。
                之前每段各出一条，结清过五次就会有五条完全一样的栏。
            -->
            <template v-for="(ep, epIndex) in episodeViewOf(g)" :key="g.person + '#' + epIndex">
              <template v-if="!ep.skip">
              <!--
                已结清 tab：段与段之间标一行「已结清 · 日期」
                文案里的日期是**上一段**收口那笔的 occurred_day ——
                这条标注压在「那段结束」的位置，才读得通「这笔结清于哪天」。
                未结清 tab 不画：那边的已结清段本身就是折叠条，再标一次是重复信息。
              -->
              <!--
                ★ 只要文字，不要上下分割线（用户本轮第 2 条）★
                  用户原话：「已结清页面，我说的是不添加上下分割线，
                  不是不添加已结清和结清日期，加回来」。
                  所以这一块里只有一段 .episode-divider-text，
                  没有 line / rule 元素，样式里也没有 border-top/bottom。
                  标注本身**必须有** —— 上一轮把整块删掉是删过头了。
              -->
              <view v-if="ep.showDividerBefore" class="episode-divider">
                <text class="episode-divider-text">{{ ep.dividerText }}</text>
              </view>

              <!--
                未结清 tab：历史已结清的段默认折叠成这一行
                ★ 折叠时只占一行高度 ★
                  点开才铺流水 —— 用户原话「自动折叠之前已结清的流水，可展开」。
              -->
              <view
                v-if="ep.collapsed"
                class="episode-collapsed"
                @click="toggleEpisode(g.person, ep.rowIndex)"
              >
                <text class="episode-collapsed-text">{{ ep.collapseText }}</text>
                <text class="episode-collapsed-arrow">›</text>
              </view>

              <view v-else class="episode-txns">
                <wd-swipe-action
                  v-for="t in episodeTxns(ep)"
                  :key="t.id"
                  v-model="swipeStates[t.id]"
                  :disabled="ep.settled"
                  class="loan-txn-swipe"
                >
                <view
                  class="txn-item"
                  @click="goTxnDetail(t.id)"
                >
                  <TxnIcon
                    :icon="t.category_icon"
                    :name="t.category_name"
                    :color="t.category_color"
                  />

                  <view class="txn-info">
                    <text class="txn-name ellipsis">{{ t.category_name || '未分类' }}</text>
                    <!--
                      徽标：用户标签 / 人员 / 待报销 / 周期 / 组合账户 / 不计收支
                      ★ 顺序唯一来源是 utils/txnBadges.js（用户第 1 条）★
                        这一页以前一个徽标都没有 —— 用户在借入借出页看到的是
                        「光秃秃的分类名 + 金额」，明明这些流水挂了标签、
                        有些还是不计收支，却完全看不出来。
                        这里直接复用首页 / 交易列表那一套描边胶囊，
                        样式与 .txn-tag 一字不差，保证同一笔账在哪个页面都长一样。
                    -->
                    <view v-if="badgesOf(t).length" class="txn-tag-list">
                      <text
                        v-for="b in badgesOf(t)"
                        :key="b.key"
                        class="txn-tag"
                        :style="{ backgroundColor: b.bg, color: b.color, borderColor: b.border }"
                      >{{ b.name }}</text>
                    </view>
                    <text class="txn-sub ellipsis">{{ txnSub(t) }}</text>
                  </view>

                  <view class="txn-right">
                    <!--
                      ★ 已结清段里只有「借出 / 借入」本金划删除线（用户本轮第 2 条）★
                        用户原话：「只借入和借出的删除线，其他和借入/借出有关的
                        不用删除线」。
                        上一轮是 `v-if="ep.settled"` 一刀切，结果「借款收回 /
                        借款归还 / 借出坏账 / 借出利息 / 借入未还 / 借入利息」
                        也全被划掉了 —— 可那几笔恰恰是**让账平掉的原因**
                        （钱收回来了、坏账核销了、利息记上了），
                        划掉它们等于说「这几笔不作数」，读起来自相矛盾。
                        只有本金那两笔在结清之后才不该再算进「当前借出 / 当前借入」。
                        判定按**分类名**（isLoanPrincipalCategory），不按 id ——
                        id 会随备份导入、分类重建而变化，名字才是稳定语义。
                    -->
                    <text
                      v-if="ep.settled && isLoanPrincipalCategory(t.category_name)"
                      class="amount-settled-strike"
                    >
                      <MoneyText :cents="t.amount_cents" :type="t.type" :size="28" :weight="500" />
                    </text>
                    <MoneyText
                      v-else
                      :cents="t.amount_cents"
                      :type="t.type"
                      :size="28"
                      :weight="500"
                    />
                    <text class="txn-time">{{ timeLabel(t.occurred_at) }}</text>
                  </view>
                </view>

                  <template #right>
                    <TxnSwipeActions
                      :show-tag="false"
                      @edit="onSwipeEdit(t)"
                      @delete="onSwipeDelete(t)"
                    />
                  </template>
                </wd-swipe-action>

                <!--
                  展开后的已结清段给一个「收起」入口
                  只有「未结清 tab 里手动展开过的段」会给（见 buildLoanEpisodeView），
                  已结清 tab 默认全展开，再给收起等于让用户把主要信息折叠掉。
                -->
                <view
                  v-if="ep.showCollapseBtn"
                  class="episode-collapse-btn"
                  @click="toggleEpisode(g.person, ep.rowIndex)"
                >
                  <text class="episode-collapse-text">收起已结清流水</text>
                  <text class="episode-collapsed-arrow up">›</text>
                </view>
              </view>
              </template>
            </template>
          </view>
        </view>

        <view class="bottom-space" />
      </view>
    </scroll-view>

    <!-- 快捷记一笔：借款收回 / 借款归还 -->
    <TxnPanel
      v-model="showPanel"
      :editing="panelEditing"
      :preset="panelPreset"
      @saved="onPanelSaved"
    />

    <!-- 全局弹窗宿主 -->
    <AppDialog />

    <!-- 更新弹窗 -->
    <UpdateDialog />
  </view>
</template>

<script>
/**
 * 借入 / 借出管理
 *
 *   onLoad 读 ?type=expense（借出）| income（借入），默认 expense。
 *
 * ★ 这一页的口径：按「人」看账，不按流水看账 ★
 *   用户原来看到的是「全部流水 / 借出 / 借款收回」三个 tab 的流水列表，
 *   但真正想知道的是「谁还欠我多少」。所以：
 *     · 上面切 未结清 / 已结清
 *     · 下面一人一组：组头是人名 + 待归还金额 + 结清按钮，组内铺他的流水
 *     · 组内差额恰好为 0 就算已结清，不存状态字段
 *   聚合逻辑全在 api/loan.js，页面只负责展示。
 *
 * ★ 人员就是备注（note）★
 *   借入借出八类的备注存的是人名，管理页按 note 分组。
 *   不建人员表：既少一次迁移，也不会出现「人员表和流水对不上」。
 *
 * ★ 借出 / 借入两个方向完全对称 ★
 *   差别只有文案和「差额正负对应的分类」，都收敛在 api/loan.js 的 pairOf() 里。
 *   页面本身除 `isIncome` 影响文案外，逻辑一字不差。
 *
 * ★ 一个人的流水可能有很多「结清批次」（v1.23）★
 *   同一个人借了还、结清，过一阵又借 —— 用户原话：
 *   「若是某位用户已结清，又产生新的借入借出，则在未结清中，
 *     自动折叠之前已结清的流水，可展开。
 *     在已结清中默认全部展开，但每次结清的中间要做分割标注已结清。」
 *   所以组内不再是「一个平铺列表」，而是按结清批次分段：
 *     · 未结清 tab：历史已结清的段默认折叠成一行「已结清 N 笔 · 点击展开」
 *     · 已结清 tab：全部展开，段与段之间标一行「已结清 · 日期」（只有文字，不画线）
 *   分段逻辑（余额何时回 0）全在 api/loan.js 的 splitLoanEpisodes 里，
 *   页面只负责「按 api 给的批次渲染 + 记折叠状态」，不再自己推余额。
 *
 * ★ 组内每一笔流水都带徽标（本轮）★
 *   用户原话：「tag 在要显示在借入/借出/报销页面的的所有流水上」。
 *   徽标的**顺序与颜色规则唯一来源**是 utils/txnBadges.js ——
 *   首页、全部交易页、详情页、最近流水组件都在用同一个函数，
 *   这一页如果自己再拼一份，同一笔账换个页面标签顺序就变了。
 *   所以这里只做两件事：加载标签表建 tagMap、把 buildTxnBadges 的结果渲染成胶囊。
 */
import { ref, reactive, computed, onMounted, onUnmounted } from 'vue'
import { onLoad, onShow, onBackPress } from '@dcloudio/uni-app'
import PageNav from '@/components/PageNav.vue'
import HeaderAction from '@/components/HeaderAction.vue'
import MoneyText from '@/components/MoneyText.vue'
import EmptyState from '@/components/EmptyState.vue'
import AppDialog from '@/components/AppDialog.vue'
import UpdateDialog from '@/components/UpdateDialog.vue'
import DetailSummaryIcon from '@/components/DetailSummaryIcon.vue'
import TxnPanel from '@/components/TxnPanel.vue'
import TxnIcon from '@/components/TxnIcon.vue'
import TxnSwipeActions from '@/components/TxnSwipeActions.vue'
import { useSettingStore } from '@/stores/setting.js'
import {
  LOAN_DIRECTIONS, listLoanGroups, settleLoanPerson, buildLoanEpisodeView,
  isLoanPrincipalCategory, loanAdjustmentText
} from '@/api/loan.js'
import { deleteTransaction } from '@/api/transaction.js'
import { ensurePresetCategories } from '@/api/category.js'
import { listTags } from '@/api/tag.js'
import { buildTxnBadges } from '@/utils/txnBadges.js'
import { handleBackPress } from '@/utils/layerStack.js'
import { bindSwipeAutoClose, closeOpenSwipes } from '@/utils/swipeState.js'
import { alertDialog, confirmDialog } from '@/utils/dialog.js'
import { formatTime, shortDateWithYear } from '@/utils/date.js'

export default {
  components: { PageNav, HeaderAction, MoneyText, EmptyState, AppDialog, UpdateDialog, DetailSummaryIcon, TxnPanel, TxnIcon, TxnSwipeActions },
  setup() {
    const settingStore = useSettingStore()

    /** 'expense' = 借出管理，'income' = 借入管理 */
    const loanType = ref('expense')

    /** 右上角快捷记账面板 */
    const showPanel = ref(false)
    const panelPreset = ref(null)
    /** 右滑编辑时传已有流水，与 panelPreset 二选一 */
    const panelEditing = ref(null)
    /** 每笔流水的右滑状态；只有未结清段会响应 */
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

    /** 'open' 未结清 / 'settled' 已结清 */
    const status = ref('open')

    const loading = ref(true)
    /** 当前 tab 下的分组（每组带自己的流水） */
    const groups = ref([])
    /** 两个 tab 的人数 + 未结清总额（汇总卡要用，所以两边都要算） */
    const openCount = ref(0)
    const settledCount = ref(0)
    const openTotal = ref(0)

    /** 首屏加载完成后，onShow 才需要再刷一次（避免和 onLoad 重复加载） */
    let ready = false

    /**
     * 标签表（用户标签徽标要用）
     *
     * ★ 为什么这一页也要加载标签 ★
     *   用户要求「tag 显示在借入/借出页面的所有流水上」。
     *   流水里只存了 tag_id，标签的名字和颜色必须靠标签表反查 ——
     *   不加载的话 buildTxnBadges 会查不到任何标签，徽标默默少一排，
     *   而且不报错，最难发现。
     */
    const tags = ref([])

    /**
     * 标签 id -> { name, color } 的映射
     *
     * ★ 建 map 而不是每行都去 list 里 find ★
     *   一笔流水可能有多个标签、一页又有几十行，
     *   线性查找是 O(行数 × 标签数)，map 是一次 O(标签数) 建好。
     *   做法与全部交易页（pages/txn/list.vue 的 tagNameMap）一致。
     */
    const tagMap = computed(() => {
      const m = {}
      for (const t of tags.value) m[t.id] = { name: t.name, color: t.color || '' }
      return m
    })

    const pageStyle = computed(() => settingStore.cssVars)
    const primaryColor = computed(() => settingStore.primaryColor)

    const isIncome = computed(() => loanType.value === 'income')
    const direction = computed(() =>
      isIncome.value ? LOAN_DIRECTIONS.borrow : LOAN_DIRECTIONS.lend
    )

    const pageTitle = computed(() => (isIncome.value ? '借入管理' : '借出管理'))
    const headEmoji = computed(() => (isIncome.value ? '📥' : '📤'))
    /** 汇总卡图标：借出=发件箱 / 借入=收件箱（与系统固定分类的 lend/borrow 一致） */
    const headIcon = computed(() => (isIncome.value ? '1F4E5' : '1F4E4'))
    const currentLabel = computed(() => (isIncome.value ? '当前借入' : '当前借出'))
    const directionText = computed(() =>
      isIncome.value ? '还欠别人多少' : '还有多少没收回来'
    )

    /**
     * 页面强调色：一律用主题色（用户本轮要求）
     *
     * ★ 用户原话 ★
     *   「借入的头像底色和手动结清按钮和待归还金额颜色
     *   和主题色保持一致」。
     *
     * ★ 之前为什么借入页用固定绿（#07C160）★
     *   想让借出 / 借入两页“一眼分得出”（绿 = 收入方向）。
     *   但用户选了其它主题色（蓝 / 橙 / 紫）时，借入页仍然是一片绿，
     *   和 App 其它地方不一致。而“区分两个方向”靠的是标题与文案
     *   （借出管理 / 借入管理、待收回 / 待归还），不靠颜色。
     *
     * ★ 必须是真实 hex ★
     *   下面用 `accentColor + '22'` 拼半透明底色，
     *   拼在 CSS 变量上会得到 `var(--app-primary)22` 这种非法值，底色直接消失。
     *   primaryColor 就是 store 里的真实 hex，可以直接拼。
     */
    const accentColor = computed(() => primaryColor.value)

    const statusTabs = [
      { key: 'open', name: '未结清' },
      { key: 'settled', name: '已结清' }
    ]

    const emptyTitle = computed(() =>
      status.value === 'open'
        ? (isIncome.value ? '没有未结清的借入' : '没有未结清的借出')
        : '还没有结清的记录'
    )
    const emptyDesc = computed(() =>
      status.value === 'open'
        ? (isIncome.value ? '向别人借的钱、还没还的部分会列在这里' : '借出去还没收回的钱会列在这里')
        : '一笔账收付相等之后，这个人会自动出现在这里'
    )

    /** 头像里显示的第一个字（没有名字时用「?」兜底） */
    function avatarText(name) {
      const s = String(name || '').trim()
      return s ? s.slice(0, 1) : '?'
    }

    /**
     * 余额文案与标签
     *
     * ★ 借出 / 借入的正数含义相反，但都表示「未结清的金额」★
     *   借出：正数 = 对方还欠我
     *   借入：正数 = 我还欠对方
     *   两边都显示绝对值，标签分开写（待收回 / 待归还 / 多归还），
     *   数字不变号 —— 变号会让用户以为算错了。
     */
    function balanceText(g) {
      if (g.settled) return '已结清'
      const v = Math.abs(g.balance)
      return `¥${(v / 100).toFixed(2)}`
    }

    function balanceLabel(g) {
      /*
       * 已结清时右侧只留大字「已结清」+ 最近结清日期，
       * 不再显示「账目已平」这个同义小标签（用户本轮要求）。
       */
      if (g.settled) return ''
      /*
       * 余额为负 = 反向多于正向：
       *   借出：对方多还了（我还欠他钱）
       *   借入：我多还了（他欠我钱）
       */
      if (g.balance < 0) return '多归还'
      return isIncome.value ? '待归还' : '待收回'
    }

    /** 余额颜色：结清走次要色，未结清走主题色 */
    function balanceColor(g) {
      return g.settled ? 'var(--app-text-3)' : accentColor.value
    }

    /**
     * 人名下方的结算摘要
     *
     * ★ 已结清不再写「借还已平」★
     *   右侧大字已经是「已结清」，下面还会显示最近结清日期；
     *   左侧再写一遍同义文案属于重复。这里只保留真正的差额金额，
     *   没有差额就留空（模板用 v-if 隐藏）。
     */
    function personSub(g) {
      const adj = loanAdjustmentText(g && g.adjustmentList)
      if (g.settled) return adj
      if (adj) return adj
      const n = Number(g.visibleCount) || 0
      return `${n} 笔 · 最近 ${g.lastDay || '—'}`
    }

    /** 组内流水的副标题：时间 · 账户 */
    /**
     * 组内流水的副标题：账户 · 日期 · 时间
     *
     * ★ 账户名放最前（用户本轮第 3 条）★
     *   用户原话：「借出/借入/报销的流水中，下方账户名显示在最前，
     *   接着跟着日期，时间」。
     *
     *   之前是「时间 · 账户」且没有日期 ——
     *   因为流水本来按日分组，日期在分组头上。
     *   但这几页的分组头是「人名」不是日期，
     *   一笔账到底是哪天的就看不出来了。
     *
     * @param {object} t 流水
     * @returns {string}
     */
    /**
     * 行副标题：账户 · 日期
     *
     * ★ 日期要带年份，且不跟时间（用户本轮第 1 条）★
     *
     * ★ 用户原话 ★
     *   「在借出借入报销页面的交易中，
     *   账户后面只显示日期，不显示时间」。
     *
     * ★ 为什么时间在这里是多余的 ★
     *   这几页的金额下面本来就有一行 .txn-time（HH:mm）。
     *   副标题再写一遍时间，同一行里会出现两个时间：
     *     副标题：工行卡 · 3/15 · 14:32
     *     金额下：14:32
     *   一目了然的冗余。而且日期不能删：
     *   这几页的分组头是**人名 / 报销单**，不是日期，
     *   删了就看不出这笔账是哪天的。
     *
     * ★ 那为什么不删金额下面那行、反而删副标题里的 ★
     *   金额下面的时间是全 App 统一位置（和首页/全部交易一致）；
     *   副标题里那个只是这几页自己加的，且与它重复。
     */
    function txnSub(t) {
      const parts = []
      parts.push(t.account_name || '无账户')
      if (t.occurred_at) {
        parts.push(shortDateWithYear(t.occurred_at))
      }
      return parts.join(' · ')
    }

    /**
     * 徽标缓存：txnId -> 徽标数组
     *
     * ★ 为什么缓存而不是模板里直接调 buildTxnBadges ★
     *   模板里要同时用 `v-if="badgesOf(t).length"` 和 `v-for="b in badgesOf(t)"`，
     *   同一个函数每行会被调用两次；这一页一屏可能有几十笔流水，
     *   每笔再遍历一遍标签集合，纯属重复计算。
     *   做成 computed：数据（groups / tags / 主题色）一变整体重算一次，
     *   之后模板取的是 map 里的现成数组，渲染多少次都不再算。
     *
     * ★ 依赖的都是响应式值 ★
     *   groups 在 load() 里整体赋值、tags 同理、primaryColor 来自 store，
     *   所以主题色一换、标签一改、结清一笔，徽标都会自动跟着重算 ——
     *   不需要在 onShow 里手动清缓存（手动清最容易漏一处）。
     */
    const badgeMap = computed(() => {
      const m = {}
      for (const g of groups.value) {
        for (const ep of episodesOf(g)) {
          for (const t of ep.txns) {
            m[t.id] = buildTxnBadges(t, {
              primaryColor: primaryColor.value,
              tagMap: tagMap.value
            })
          }
        }
      }
      return m
    })

    /**
     * 取一笔流水的徽标（模板里用）
     *
     * 顺序与配色规则全部在 utils/txnBadges.js 里，本页不参与判断；
     * 这里只负责从缓存里取，并给拿不到的情况一个空数组（模板 .length 才不会报错）。
     *
     * @param {object} t 流水
     * @returns {Array<{key:string,name:string,color:string,bg:string,border:string}>}
     */
    function badgesOf(t) {
      return (t && badgeMap.value[t.id]) || []
    }

    function timeLabel(ts) {
      return formatTime(ts)
    }

    function goTxnDetail(id) {
      uni.navigateTo({ url: `/pages/txn/detail?id=${id}` })
    }

    /* ------------------------------------------------ 结清批次（分段展示） */

    /**
     * 折叠状态：key = `人员名#段序号`，值 true = 用户手动展开过。
     *
     * ★ 只记「展开」，不记「折叠」★
     *   默认折叠是页面规则（未结清 tab 里历史已结清的段），
     *   如果反过来记「折叠」，换 tab / 刷新后还要把默认值逐个补回去，
     *   一旦漏补就会回到「上次的样子」，和用户预期不符。
     *   现在「有没有这个 key」就是唯一真相：没有 = 按默认规则。
     *
     * ★ key 里必须带人员名 ★
     *   段序号从 0 开始，每个人都有自己的第 0 段；
     *   只用序号当 key 的话，展开张三的第 0 段会顺带展开李四的第 0 段。
     */
    const episodeOpen = reactive({})

    /** 人员 + 段序号 → 折叠状态 key */
    function episodeKey(person, index) {
      return `${person || ''}#${index}`
    }

    /**
     * 这一组里最新一笔流水的创建时间
     *
     * ★ 用 created_at 而不是 occurred_at ★
     *   用户可能补记一笔日期更早的借款，但「刚刚新增」这个动作
     *   只有 created_at 能反映出来。历史折叠组是否还有效，
     *   看的是「展开之后有没有再产生新流水」。
     */
    function latestTxnCreatedAt(g) {
      let max = 0
      for (const ep of episodesOf(g)) {
        for (const t of ep.txns || []) {
          const ts = Number(t.created_at) || 0
          if (ts > max) max = ts
        }
      }
      return max
    }

    /**
     * 历史折叠组此刻是否展开
     *
     * ★ 展开状态存的是「展开时刻」而不是 true ★
     *   已结清的人再产生一笔借出/借入后，created_at 会晚于展开时刻，
     *   旧状态自动失效 → 回落到折叠。
     *   普通刷新 / 切 tab 没有新流水 → 时间仍有效 → 保留手动展开。
     *   这样不依赖 load 顺序、分段 id 或上一次的结清状态。
     */
    function historyIsExpanded(g) {
      const at = Number(episodeOpen[episodeKey(g.person, -1)]) || 0
      return at > 0 && at >= latestTxnCreatedAt(g)
    }

    /**
     * 取某个人的分段。
     *
     * ★ 为什么要兜底 ★
     *   分段是 api/loan.js 的 listLoanGroups 附带的字段（episodes）。
     *   万一拿到的是旧数据 / 字段缺失，直接 v-for g.episodes 会什么都不渲染 ——
     *   页面看着像「这人的流水丢了」。兜底成一整段「未结清」，
     *   展示效果就退回到改造前的平铺，至少不丢信息。
     */
    function episodesOf(g) {
      const eps = g && Array.isArray(g.episodes) ? g.episodes : []
      if (eps.length > 0) return eps
      const txns = (g && Array.isArray(g.txns)) ? g.txns : []
      return [{
        /*
         * 兜底也要尊重组头的结清状态：
         *   以前一律 settled:false，脏数据/分段异常时会出现
         *   「组头写已结清、下面却没有日期标注」的矛盾。
         */
        settled: !!g.settled,
        txns,
        displayTxns: (g && Array.isArray(g.displayTxns)) ? g.displayTxns : txns,
        balance: Number(g && g.balance) || 0,
        fromDay: '',
        toDay: '',
        closingDay: g && g.settled ? (g.lastClosingDay || '') : ''
      }]
    }

    /**
     * 某个人这一组的「段视图」：分段 + 折叠 / 分割标注的展示规则。
     *
     * ★ 规则全在 api/loan.js 的 buildLoanEpisodeView 里 ★
     *   页面只提供两样东西：当前 tab（决定默认折叠规则）
     *   和「用户手动展开过哪些段」（episodeOpen）。
     *   这样「什么时候折叠、分割线画在哪」是纯函数，可以直接单测 ——
     *   放在页面里就只能靠读源码断言，改坏了测试也发现不了。
     *
     * ★ 为什么用 computed 思路而不是在 load() 里算死 ★
     *   折叠 / 展开是「点一下立刻变」的交互，只改 episodeOpen；
     *   如果视图是 load 时算死的，点折叠条页面不会有任何反应。
     *   这里做成 setup 内的普通函数 + 模板里直接调用：
     *   episodeOpen 是 reactive 的，读它会建立依赖，改了就重渲染。
     */
    function episodeViewOf(g) {
      return buildLoanEpisodeView(episodesOf(g), {
        status: status.value,
        isExpanded: (index) => {
          if (index === -1) return historyIsExpanded(g)
          return !!episodeOpen[episodeKey(g.person, index)]
        }
      })
    }

    /**
     * 段内流水按「最近的在前」返回。
     *
     * ★ 为什么倒序 ★
     *   splitLoanEpisodes 必须按时间正序走才能判断「余额何时回 0」，
     *   所以它返回的 txns 是正序的。但页面从上往下读，最近的一笔要在最上面
     *   （和首页、交易列表一致）。这里只反转返回副本，不动 api 给的数组。
     */
    function episodeTxns(ep) {
      const list = ep && Array.isArray(ep.displayTxns)
        ? ep.displayTxns
        : (ep && Array.isArray(ep.txns) ? ep.txns : [])
      return list.slice().reverse()
    }

    /** 点折叠条 / 收起按钮：翻转这一段的展开状态 */
    function toggleEpisode(person, index) {
      const key = episodeKey(person, index)
      if (index === -1) {
        /*
         * 历史组存「展开时刻」：
         *   展开后只要又产生了新流水，当前时间就会大于展开时刻，
         *   旧状态自然失效，自动折叠。
         */
        const g = groups.value.find((x) => x.person === person)
        if (g && historyIsExpanded(g)) {
          delete episodeOpen[key]
        } else {
          episodeOpen[key] = Date.now()
        }
        return
      }
      if (episodeOpen[key]) delete episodeOpen[key]
      else episodeOpen[key] = true
    }

    /**
     * 清理已经不存在的折叠 key。
     *
     * ★ 为什么必须清 ★
     *   用户点「手动结清」/ 删了一笔之后再刷新，分段会重新算 ——
     *   原来 3 段可能变成 2 段。旧 key 留着不会报错，
     *   但下次这个人又长出第 3 段时，会莫名其妙地保持「上次展开过」的状态，
     *   用户没法解释为什么这一段的默认行为和别人不一样。
     *   做法和清理折叠 key 一致：只留当前数据里还活着的 key。
     */
      function pruneEpisodeStates(list) {
      const alive = new Set()
      for (const g of list) {
        const eps = episodesOf(g)
        /*
         * ★ 历史组的 key 下标是 -1（用户本轮第 5 条）★
         *   未结清 tab 把所有已结清段合成一个折叠组，
         *   展开状态存在 `person#-1` 上。
         *   只清理旧的逐段 key 会把它当成垃圾删掉 ——
         *   用户每次刷新都得重新展开一遍。
         */
        let hasSettled = false
        for (let i = 0; i < eps.length; i++) {
          if (eps[i].settled) {
            alive.add(episodeKey(g.person, i))
            hasSettled = true
          }
        }
        if (hasSettled) alive.add(episodeKey(g.person, -1))
      }
      for (const key of Object.keys(episodeOpen)) {
        if (!alive.has(key)) delete episodeOpen[key]
      }
    }

    /**
     * 加载分组
     *
     * ★ 两个 tab 的人数都要算 ★
     *   汇总卡要显示「未结清 N 人 / 已结清 M 人」，
     *   只查当前 tab 的话另一个数字永远是 0。
     *   一次 all 查回来在 JS 里分两边，比查两次少一趟 SQL。
     */
    async function load() {
      loading.value = true
      try {
        /*
         * ★ 标签表和分组一起查（本轮：徽标要显示用户标签）★
         *   两个查询互不依赖，Promise.all 并发发出去，
         *   比「先等分组、再等标签」少一趟往返 —— 这一页是高频进出的。
         *   ★ 标签查失败不能让整页白屏 ★
         *     分组才是这页的主体，标签只影响一排小胶囊。
         *     所以 catch 成空数组（徽标里就只是少「用户标签」那几项），
         *     和全部交易页 listTags 的用法保持同一套容错思路。
         */
        const [all, tagList] = await Promise.all([
          listLoanGroups(direction.value, 'all'),
          listTags().catch(() => [])
        ])
        tags.value = tagList || []

        const open = all.filter((g) => !g.settled)
        const settled = all.filter((g) => g.settled)

        /*
         * ★ 每次加载都把未结清人员的历史组恢复为折叠 ★
         *   用户要求：已结清的人再次产生借出/借入后，旧的已结清单要收起。
         *   之前的「按指纹 / 按时间判断」都依赖状态传递的先后顺序；
         *   这里直接在每次 load 后清掉历史组展开状态，
         *   保证只要页面拿到新数据，历史一定是折叠的。
         *   用户手动展开只在本次停留期间有效，下一次加载恢复折叠。
         */
        for (const g of open) {
          const key = episodeKey(g.person, -1)
          if (episodeOpen[key]) delete episodeOpen[key]
        }

        openCount.value = open.length
        settledCount.value = settled.length
        /*
         * 「当前借出 / 当前借入」= 所有未结清余额之和
         *
         * ★ 用 balance 而不是 total - back ★
         *   balance 已经把结清那两笔算进去了（结清过的人余额正好为 0），
         *   直接用 total - back 会把已经核销的坏账又算成欠款。
         */
        openTotal.value = open.reduce((acc, g) => acc + Math.abs(g.balance), 0)

        groups.value = status.value === 'open' ? open : settled
        /*
         * 刷新后清理失效的折叠 key。
         * 必须在 groups.value 赋值之后 —— 它的存活判断依赖刚拿到的分段。
         */
        pruneEpisodeStates(groups.value)
      } catch (e) {
        console.warn('[loan] 加载人员账目失败:', e && e.message)
        groups.value = []
        openCount.value = 0
        settledCount.value = 0
        openTotal.value = 0
      } finally {
        loading.value = false
      }
    }

    /**
     * 切换 未结清 / 已结清。
     *
     * ★ 切 tab 时折叠状态不清 ★
     *   折叠的默认值本来就随 tab 变（已结清 tab 一律展开，见 buildLoanEpisodeView），
     *   清掉反而会让用户「在未结清里展开过、切走再切回来」时又变回折叠。
     *   这里只负责重新取数，失效的 key 由 load() 里的 pruneEpisodeStates 清。
     */
    function switchStatus(key) {
      if (status.value === key) return
      closeOpenSwipes(swipeStates)
      status.value = key
      load()
    }

    /**
     * 手动结清
     *
     * ★ 不输入金额，差额自动算 ★
     *   用户原话「肯定是自动计算了，多还了的，少还了的还算不出来吗」。
     *   这里只做二次确认 + 说清会生成哪一笔：
     *     借出 余额 > 0 → 「还差 ¥x 收不回来，记为借出坏账（支出）」
     *     借出 余额 < 0 → 「对方多还了 ¥x，记为借出利息（收入）」
     *     借入 余额 > 0 → 「还差 ¥x 不用还了，记为借入未还（收入）」
     *     借入 余额 < 0 → 「多还了 ¥x，记为借入利息（支出）」
     */
    async function onSettle(g) {
      const diff = g.balance
      const yuan = (Math.abs(diff) / 100).toFixed(2)

      /*
       * ★ 余额已经是 0 就不该走到这里 ★
       *   列表是按 settled 分好的，理论不会出现；
       *   但用户可能在别处删了一笔，页面数据是旧的 ——
       *   这时提示刷新，而不是写一笔 0 元流水（金额必须 > 0，会保存失败）。
       */
      if (diff === 0) {
        await alertDialog({ title: '已经是结清状态', content: '刷新一下列表再试' })
        load()
        return
      }

      const isPositive = diff > 0
      const content = settleHint(isPositive, yuan)
      const title = settleTitle(isPositive)
      const ok = await confirmDialog({
        title,
        content,
        confirmText: '确认结清',
        cancelText: '取消'
      })
      if (!ok) return

      try {
        await settleLoanPerson(g.person, direction.value)
        uni.$emit('txn:changed')
        uni.showToast({ title: '已结清', icon: 'success' })
        await load()
      } catch (e) {
        await alertDialog({ title: '结清失败', content: e.message || '请稍后重试' })
      }
    }

    /** 结清确认框标题（按方向 + 差额正负） */
    function settleTitle(isPositive) {
      if (isIncome.value) {
        return isPositive ? '确认记为借入未还？' : '确认记为借入利息？'
      }
      return isPositive ? '确认记为坏账？' : '确认记为利息？'
    }

    /** 结清确认框正文：说清楚会写哪一类、金额多少 */
    function settleHint(isPositive, yuan) {
      if (isIncome.value) {
        return isPositive
          ? `还差 ¥${yuan} 不用还了，将记为「借入未还」收入，计入收支。`
          : `你多还了 ¥${yuan}，将记为「借入利息」支出，计入收支。`
      }
      return isPositive
        ? `还有 ¥${yuan} 收不回来，将记为「借出坏账」支出，计入收支。`
        : `对方多还了 ¥${yuan}，将记为「借出利息」收入，计入收支。`
    }

    /**
     * 打开「借款收回 / 借款归还」面板。
     *
     * @param {object} patch 额外预填：人员 / 金额 / 默认账户
     */
    async function openBackPanelWith(patch = {}) {
      if (showPanel.value) return
      try {
        const cats = await ensurePresetCategories()
        const categoryId = isIncome.value ? cats.borrowBackId : cats.lendBackId
        if (!categoryId) throw new Error('借款分类未就绪，请重启应用后重试')
        panelPreset.value = {
          type: isIncome.value ? 'expense' : 'income',
          category_id: categoryId,
          ...patch
        }
        panelEditing.value = null
        showPanel.value = true
      } catch (e) {
        alertDialog({
          title: '无法打开记账面板',
          content: (e && e.message) || '请稍后重试'
        })
      }
    }

    /**
     * 右上角快捷记账
     *
     * ★ 借出页记「借款收回」，借入页记「借款归还」★
     *   两者都是反向流水，人员仍需用户在面板里填/选；
     *   这里只负责把类型和分类预置好，省掉从分类树里翻半天。
     */
    function openBackPanel() {
      return openBackPanelWith({ note: '' })
    }

    /** 未结清人员的「借款收回 / 归还」：金额 / 人员 / 默认账户都预填好 */
    function openBackPanelFor(g) {
      if (!g || g.settled) return
      const amount = Math.abs(Number(g.balance) || 0)
      if (!amount) return
      return openBackPanelWith({
        note: g.person,
        amount_cents: amount,
        account_id: settingStore.settings.defaultAccountId || ''
      })
    }

    /** 面板保存后刷新本页分组 */
    function onPanelSaved() {
      showPanel.value = false
      panelEditing.value = null
      panelPreset.value = null
      load()
    }

    /** 右滑未结清流水：编辑这笔借入 / 借出 */
    function onSwipeEdit(t) {
      if (!t) return
      swipeStates[t.id] = 'close'
      panelPreset.value = null
      panelEditing.value = t
      showPanel.value = true
    }

    /** 右滑未结清流水：确认后删除 */
    async function onSwipeDelete(t) {
      if (!t) return
      // 点删除立即收起右滑，再弹确认框
      swipeStates[t.id] = 'close'
      const ok = await confirmDialog({
        title: '删除这笔借入 / 借出流水？',
        content: '删除后会同步修正账户余额；如果这是本金，结清状态也会重新计算。',
        confirmText: '删除',
        danger: true
      })
      if (!ok) return
      try {
        await deleteTransaction(t.id)
        uni.$emit('txn:changed')
        uni.showToast({ title: '已删除', icon: 'success' })
        await load()
      } catch (e) {
        await alertDialog({ title: '删除失败', content: e.message || '请稍后重试' })
      }
    }

    function goBack() {
      uni.navigateBack()
    }

    onLoad(async (options) => {
      const raw = String((options && options.type) || '').toLowerCase()
      loanType.value = raw === 'income' ? 'income' : 'expense'

      if (!settingStore.loaded) await settingStore.load()
      await load()
      ready = true
    })

    onShow(async () => {
      settingStore.syncSystemTheme()
      if (ready) await load()
    })

    /*
     * ★ 其它页面新增/修改流水后，本页立即重算 ★
     *   用户在首页记了一笔「借出/借入」后回到本页，
     *   只靠 onShow 在部分跳转路径下可能拿不到最新数据；
     *   store 的 create/update/remove 会发 txn:changed，
     *   这里收到就重新加载，保证历史折叠状态按新数据重算。
     */
    function onTxnChanged() {
      if (ready) load()
    }
    uni.$on('txn:changed', onTxnChanged)
    onUnmounted(() => {
      try { uni.$off('txn:changed', onTxnChanged) } catch (e) {}
    })

    // 侧滑返回 / 物理返回键：弹层优先，没有再收右滑
    onBackPress(() => {
      // 弹层优先：同时存在弹层和右滑时，先收最上层弹层
      if (handleBackPress()) return true
      if (closeOpenSwipes(swipeStates)) return true
      return false
    })

    return {
      settingStore, loanType, status, loading, groups, openCount, settledCount, openTotal,
      pageStyle, primaryColor, isIncome, pageTitle, headEmoji, headIcon, currentLabel, directionText,
      accentColor, statusTabs, emptyTitle, emptyDesc,
      avatarText, balanceText, balanceLabel, balanceColor, personSub,
      txnSub, timeLabel, goTxnDetail,
      /*
       * 徽标：badgesOf 负责注入主题色与标签表，顺序规则在 utils/txnBadges.js；
       * isLoanPrincipalCategory 决定「已结清段里哪几笔划删除线」——
       * 它来自 api/loan.js（按分类名判断本金），页面不重复实现一份名单。
       */
      badgesOf, isLoanPrincipalCategory,
      // 结清批次分段：episodeViewOf 给出「分段 + 折叠 / 分割标注」的展示规则
      episodeViewOf, episodeTxns, toggleEpisode,
      showPanel, panelPreset, panelEditing, swipeStates,
      openBackPanel, openBackPanelFor, onPanelSaved,
      onSwipeEdit, onSwipeDelete,
      switchStatus, onSettle, goBack
    }
  }
}

</script>

<style scoped>
.page-scroll {
  padding: 0 32rpx;
}

/* 汇总卡：与其它详情页同一套渐变 + 阴影 */
.summary-card {
  background: linear-gradient(135deg, var(--app-hero-from), var(--app-card));
  border-radius: 24rpx;
  padding: 32rpx;
  margin-top: 16rpx;
  box-shadow: var(--app-shadow);
}

.summary-head {
  display: flex;
  align-items: center;
  gap: 20rpx;
  margin-bottom: 28rpx;
}

.summary-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 6rpx;
  min-width: 0;
}

.summary-name {
  font-size: 32rpx;
  font-weight: 600;
  color: var(--app-text);
}

.summary-type {
  font-size: 22rpx;
  color: var(--app-text-3);
}

.summary-rows {
  margin-top: 28rpx;
  padding-top: 20rpx;
  border-top: 1rpx solid var(--app-line);
  display: flex;
  flex-direction: column;
  gap: 14rpx;
}

.summary-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.summary-row-label {
  font-size: 24rpx;
  color: var(--app-text-3);
}

.summary-row-value {
  font-size: 26rpx;
  color: var(--app-text-2);
}

/* ------------------------------------------------- 未结清 / 已结清 切换 */

/*
 * 只补外距，外观全部来自 App.vue 的全局 .seg-toggle
 * ★ 不在这里重写底色/圆角 ★
 *   一旦这里覆盖，分段控件又会和记账页、筛选条长得不一样 ——
 *   那正是这轮要消灭的问题。
 */
/*
 * 未结清 / 已结清 分段条
 *
 * ★ 只补外距，外观全部来自 App.vue 的全局 .seg-toggle（用户本轮第 3 条）★
 *   用户反馈「借出/借入页面中间的 tab 切换和分类页/报销页样式不一致」。
 *   根因就是这里曾经单独覆盖过底色（--app-card-2 + 描边），
 *   而分类页 / 报销页用的是全局默认（--app-line 底槽 + 白块）——
 *   三个页面三种长相。
 *   现在把覆盖删掉，三处完全一致；以后要改就改 App.vue 一处。
 */
.status-toggle {
  margin: 24rpx 0 8rpx;
}

/* ------------------------------------------------------- 人员分组 */

.group-list {
  display: flex;
  flex-direction: column;
  gap: 20rpx;
  margin-top: 16rpx;
}

/*
 * 一个人员分组 = 组头 + 按钮 + 他自己的流水
 *
 * 视觉上做成一张卡片：组头是浅一层底（--app-card-2），
 * 下面的流水是卡片底色，两者用圆角套着 ——
 * 和首页「按日期分组」的观感一致（日期条 → 当天流水）。
 */
/*
 * 人员分组卡片
 *
 * ★ 为什么加一圈描边（用户本轮第 6 条）★
 *   浅色下 `--app-card` 是纯白、页面底色 #F7F8FA 也是近白，
 *   只靠 16rpx 模糊半径的阴影几乎看不出边界 ——
 *   尤其在窄边框手机上，卡片像是直接画在背景上。
 *   补一条 `--app-line` 的 1rpx 描边，深浅色模式下边界都明确。
 *   （阴影保留：它负责「浮起」的层次，描边负责「轮廓」。两者作用不同。）
 */
.person-group {
  background-color: var(--app-card);
  border: 1rpx solid var(--app-line);
  border-radius: 20rpx;
  overflow: hidden;
  box-shadow: var(--app-shadow);
}

/* 未结清人员：手动结清 + 借款收回 / 归还并排 */
.person-actions {
  display: flex;
  align-items: center;
  gap: 10rpx;
}

.quick-back-btn {
  font-size: 22rpx;
  line-height: 1;
  padding: 7rpx 18rpx;
  border-radius: 14rpx;
  color: #ffffff;
  white-space: nowrap;
}

/*
 * 组头（人名那一行）：主题色渐变
 *
 * ★ 用户本轮第 1 条指定的就是这一块 ★
 *   用户原话「我指的添加渐变色的地方是借出借入页面的人名这个背景」——
 *   不是顶部汇总卡（那张本来就有渐变），而是每个人的组头。


 */
.group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
  padding: 20rpx 24rpx;
  /*
   * ★ 颜色走 --app-subhead-bg，而不是再组一条 gradient（用户本轮第 3 条）★
   *
   *   用户原话：「在「借入借出」名字背后…在深色模式下：
   *   它应该是一个平均铺满的灰色，而不是渐变色。
   *   这个灰色要跟下面交易记录背景的黑色有一定的区分度」。
   *
   *   所以这里不能再写死一条 linear-gradient：
   *   渐变是「一畴那边淡下去」的效果，而用户要的是一整层均匀的灰。
   *   具体用渐变还是纯色、用哪个灰，全交给 token 按深浅色自己决定：
   *     浅色 → 白底泛一点主题色的渐变（过渡自然）
   *     暗色 → 平铺 #2C2C2E（比明细的 #1C1C1E 亮一档，能分出层级）
   */
  background: var(--app-subhead-bg);
}

.group-head-left {
  display: flex;
  align-items: center;
  gap: 16rpx;
  min-width: 0;
  flex: 1;
}

/* 头像：名字首字，主题色 13% 底 */
.person-avatar {
  width: 64rpx;
  height: 64rpx;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.person-avatar-text {
  font-size: 26rpx;
  font-weight: 600;
}

.person-meta {
  display: flex;
  flex-direction: column;
  gap: 4rpx;
  min-width: 0;
  flex: 1;
}

.person-name {
  font-size: 30rpx;
  font-weight: 500;
  color: var(--app-text);
}

.person-sub {
  font-size: 21rpx;
  color: var(--app-text-3);
}

/*
 * 组头右列：第一行「标签 + 金额」，第二行「手动结清」
 *
 * ★ 两行对两行 ★
 *   左列是「人名 / N 笔 · 最近日期」两行，右列也是两行 ——
 *   整块高度由两边共同撑起，不会出现一侧空一截。
 *   这也是用户要求的「右边金额+按钮高度和左边一致」。
 *
 * ★ 右列内容整体靠右对齐 ★
 *   姓名在左、金额在右是列表的常规读法；
 *   两行都贴右边界，纵向看是一条整齐的线。
 */
.group-head-right {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  justify-content: center;
  gap: 8rpx;
  flex-shrink: 0;
}

/*
 * 金额那一行：标签 + 数字横排
 *
 * ★ 为什么 label 在金额左边 ★
 *   「待归还 ¥300」是中文习惯的读法（先说是什么，再说多少）；
 *   反过来「¥300 待归还」在小屏上会让数字和左边界不齐，眼睛要来回找。
 *   金额用 tabular-nums，多行之间小数点自然对齐。
 */
.balance-row {
  display: flex;
  flex-direction: row;
  align-items: baseline;
  gap: 8rpx;
}

.person-balance {
  font-size: 32rpx;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.person-balance-label {
  font-size: 21rpx;
  color: var(--app-text-3);
  flex-shrink: 0;
}

/* 已结清：大字下方的最近结清日期 */
.person-settled-date {
  font-size: 20rpx;
  color: var(--app-text-3);
  font-variant-numeric: tabular-nums;
}

/*
 * 结清按钮：右列的第二行
 *
 * ★ 尺寸要克制 ★
 *   它挂在组头里，不能再是 48rpx 高的大按钮 ——
 *   否则会把这行撑高，右侧又比左侧长一截，白改。
 *   22rpx 字 + 上下 6rpx 内边距，整行高度约 36rpx，
 *   和左边「N 笔 · 最近日期」那行视觉重量相当。
 */
.settle-btn {
  font-size: 22rpx;
  line-height: 1;
  padding: 6rpx 18rpx;
  border-radius: 14rpx;
  border: 1rpx solid;
  background-color: transparent;
  white-space: nowrap;
}

/* 组内流水 */
.group-txns {
  display: flex;
  flex-direction: column;
}

/*
 * 一批已结清的流水（一段）
 *
 * 本身不画任何边框 —— 段内的 .txn-item 自己带上边框，
 * 这里只负责让段与段之间能塞下折叠条 / 分割标注。
 */
.episode-txns {
  display: flex;
  flex-direction: column;
}

/* 未结清流水右滑：背景跟卡片一致，避免滑开时露出透明 */
.loan-txn-swipe {
  background-color: var(--app-card);
}

/*
 * 折叠条：未结清 tab 里「之前已结清」的那几段
 *
 * ★ 高度要压到最低 ★
 *   折叠的意义就是「不占地方」。这里只有一行小字 + 一个箭头，
 *   上下 16rpx 内边距，视觉上接近一条分割线而不是一行列表项 ——
 *   一眼能看出它是「折叠摘要」，不会误当成一笔流水。
 *
 * ★ 底色用 --app-card-2 ★
 *   和组头同色，表示它是「组的附属信息」而不是明细；
 *   深色模式下也是同一套变量，不用另写深色覆盖。
 */
.episode-collapsed {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
  padding: 16rpx 24rpx;
  border-top: 1rpx solid var(--app-line);
  background-color: var(--app-card-2);
}

.episode-collapsed-text {
  font-size: 22rpx;
  color: var(--app-text-3);
}

/* 折叠箭头：展开时 rotate(90deg) 朝下，收起时朝右 */
.episode-collapsed-arrow {
  font-size: 26rpx;
  color: var(--app-text-3);
  line-height: 1;
  transform: rotate(90deg);
}

.episode-collapsed-arrow.up {
  transform: rotate(-90deg);
}

/* 展开后的「收起」入口：同样是低存在感的一行小字 */
.episode-collapse-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8rpx;
  padding: 14rpx 24rpx;
  border-top: 1rpx solid var(--app-line);
}

.episode-collapse-text {
  font-size: 21rpx;
  color: var(--app-text-3);
}

/*
 * 已结清 tab 的段间标注：「已结清 · 2026-11-08」
 *
 * ★ 只有文字，没有上下分割线（用户本轮第 2 条）★
 *   用户原话：「已结清页面，我说的是不添加上下分割线，不是不添加
 *   已结清和结清日期，加回来」。
 *   上一轮把整块（文字 + 两条线）一起删了，这一轮只把文字加回来：
 *   结构上**只有一段 text**，样式里刻意不写 border-top / border-bottom，
 *   也不再有 .episode-divider-line 之类的元素 ——
 *   只要有人想加回横线，就得新加一个元素，一眼就能看出是违背需求的改动。
 *
 * ★ 为什么不像折叠条那样铺满 --app-card-2 底色 ★
 *   它是一条「分段说明」而不是一段可点的内容：
 *   铺底色会让它看起来像一行流水，用户会去点它。
 *   居中 + 次要色小字，读起来是「上面那段到此为止」的注释。
 */
.episode-divider {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 18rpx 24rpx;
}

.episode-divider-text {
  font-size: 20rpx;
  color: var(--app-text-3);
  /* 数字等宽：多条标注上下对齐，日期长短不一时不会跳动 */
  font-variant-numeric: tabular-nums;
}

/*
 * 已结清段里「借出 / 借入」本金的金额：划删除线（用户本轮第 2 条）
 *
 * ★ 为什么用 text-decoration 包一层而不是改 MoneyText ★
 *   MoneyText 是所有金额的统一出口，给它加删除线开关会污染其它调用点。
 *   这里是「这笔本金已经结清、不再计入当前借出」的纯展示语义。
 *   ★ 为什么不用 opacity ★
 *     压暗会让金额和其它行的对比度变化，看着像禁用态；
 *     删除线只表达「不再作数」，两回事。
 *   ★ 只作用于本金两笔 ★
 *     判定在模板里用 isLoanPrincipalCategory(t.category_name)，
 *     不在这里按样式范围放开 —— 样式只负责「划掉」这件事本身。
 */
.amount-settled-strike {
  text-decoration: line-through;
  opacity: 0.7;
  display: flex;
  align-items: baseline;
}

.txn-item {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 16rpx 24rpx;
  /*
   * 分隔线与其他流水页统一：改用更淡的 --app-divider。
   * 这里保留 border-top（段内第一行靠它与段头分开），
   * 但颜色降到和首页 / 全部交易同一个档次。
   */
  border-top: 1px solid var(--app-divider);
}

.txn-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6rpx;
}

.txn-name {
  font-size: 28rpx;
  color: var(--app-text);
}

/*
 * 徽标一行：可换行，全部展示（本轮新增）
 *
 * ★ 样式从 pages/txn/list.vue 原样复制 ★
 *   用户第 1 条要求「tag 显示在借入/借出/报销页面的所有流水上」，
 *   所以这一排胶囊必须和首页 / 全部交易页**长得一模一样** ——
 *   同一笔账在两个页面里颜色、圆角、字号不同，用户会以为是两套数据。
 *   两处样式各自 scoped，没法共享，只能同步复制；
 *   改这里时请顺手看一眼 pages/txn/list.vue 的 .txn-tag-list / .txn-tag，
 *   那边是「范本」，这边是「副本」。
 *
 * ★ flex-wrap: wrap 而不是省略号 ★
 *   一笔账可能同时挂 3 个标签 + 人员 + 不计收支，
 *   挤在一行会被裁掉，而裁掉的恰恰可能是「不计收支」这种关键信息。
 *   换行最多让行高高一点，不会丢信息。
 */
.txn-tag-list {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6rpx;
  min-width: 0;
}

/*
 * 徽标胶囊：1rpx 实线描边 + 12% 同色浅底 + 同色文字
 *
 * ★ color / background-color / border-color 全部由模板内联覆盖 ★
 *   （见 .txn-tag-list 里的 :style="...b.bg, b.color, b.border"）
 *   这里写的是「标签没设颜色」时的中性灰兜底 ——
 *   buildTxnBadges 对无颜色标签返回的正是 --app-text-2 / --app-card-2 这套，
 *   和这里的兜底值一致，所以不会出现「有的标签突然变透明」。
 *   ★ 全部走 CSS 变量 ★
 *     深浅色模式由变量自己切换，这一页不写任何 @media 或写死色值。
 */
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
  font-size: 22rpx;
  color: var(--app-text-3);
}

.txn-right {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4rpx;
  flex-shrink: 0;
}

.txn-time {
  font-size: 20rpx;
  color: var(--app-text-3);
  font-variant-numeric: tabular-nums;
}

/* 空态卡片 */
.empty-wrap {
  background-color: var(--app-card);
  border-radius: 20rpx;
  margin-top: 16rpx;
}

.ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
