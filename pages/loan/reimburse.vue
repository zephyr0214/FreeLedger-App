<template>
  <view class="app-page" :class="settingStore.wotClass" :style="pageStyle">
    <!--
      报销管理

      ★ 两个 tab 现在是两套读法 ★
        待报销 = 流水列表（还没成为一张单）：右滑单笔报销、长按多选批量报销。
        已报销 = 报销单卡片列表（v23 起）：一次报销就是一张单，
                 单头是「什么时候报的 / 报到哪个账户 / 实报多少」，
                 单里是被报销的那几笔 + 自动生成的到账/坏账/盈余。

      ★ 右上角「报销」只在多选模式出现 ★
        日常是「右滑单条报销」，批量时才是「勾几条一起报销」。
        两种入口都留着，但一次只让用户看见一个 ——
        右下角常驻一个「报销」按钮会和右滑手势打架（用户不知道该用哪个）。
    -->
    <PageNav title="报销管理" @back="goBack">
      <template #right>
        <text v-if="selectMode" class="nav-done" @click="onBatchReimburse">报销</text>
        <!--
          ★ 这里必须写 summary.pendingCount ★
            之前写成了裸的 pendingCount，而 setup() 的 return 里
            根本没有这个变量（它在 summary 对象里）——
            模板读不到它，每次渲染都会打一条
            「Property "pendingCount" was accessed during render but is not defined」警告，
            而且这个条件永远为 false，右上角的「多选」入口根本不会出现。
        -->
        <text v-else-if="summary.pendingCount > 0" class="nav-done" @click="toggleSelectMode">多选</text>
      </template>
    </PageNav>

    <scroll-view class="page-scroll" scroll-y @scroll="onListScroll">
      <!--
        汇总卡（复用借入借出管理页那套）

        ★ 只放「待报销」的两个数 ★
          用户打开这一页 90% 是为了「还有多少钱没报下来」，
          已报销总额是历史数据，放在下面的 tab 里看就够了。
      -->
      <view class="summary-card">
        <view class="summary-head">
          <DetailSummaryIcon icon="1F9FE" :color="accentColor" />
          <view class="summary-info">
            <text class="summary-name">待报销</text>
            <text class="summary-type">等公司打钱回来的钱</text>
          </view>
        </view>

        <MoneyText :cents="summary.pendingAmount" :type="'expense'" :size="64" :weight="600" />

        <view class="summary-rows">
          <view class="summary-row">
            <text class="summary-row-label">待报销笔数</text>
            <text class="summary-row-value">{{ summary.pendingCount }} 笔</text>
          </view>
          <view class="summary-row">
            <text class="summary-row-label">累计已报销</text>
            <text class="summary-row-value">¥{{ yuan(summary.doneAmount) }}</text>
          </view>
        </view>
      </view>

      <!-- 待报销 / 已报销：复用全局分段控件，不另写一套 tab -->
      <view class="seg-toggle seg-toggle--block status-toggle">
        <text
          v-for="s in statusTabs"
          :key="s.key"
          class="seg-item"
          :class="{ active: status === s.key }"
          @click="switchStatus(s.key)"
        >{{ s.name }}（{{ s.key === 'pending' ? summary.pendingCount : summary.doneCount }}）</text>
      </view>

      <!-- 空态 -->
      <view v-if="!loading && isEmpty" class="empty-wrap">
        <EmptyState emoji="🧾" :title="emptyTitle" :desc="emptyDesc" />
      </view>

      <!--
        待报销：按「支出时间」分组（和交易列表同一个读法）

        ★ 每行右滑露出「报销」★
          wd-swipe-action 的整个右滑区只 emit 一个事件，分不出按了哪个按钮，
          所以按钮自己绑 @click.stop。
        ★ 每行可长按进入多选 ★
          长按任意一行 → 进入多选模式，行首出现勾选框，
          右上角出现「报销」。
      -->
      <view v-else-if="status === 'pending'" class="group-list">
        <view v-for="g in groups" :key="g.day" class="day-group">
          <text class="day-title">{{ g.title }}</text>

          <view class="day-card">
            <wd-swipe-action
              v-for="t in g.list"
              :key="t.id"
              v-model="swipeStates[t.id]"
              :disabled="selectMode"
              class="txn-swipe"
            >
              <!--
                ★ 长按进多选：自己判定，不用平台的 @longpress（用户反馈：滑动时误触多选）★
                  与「全部交易」页共用 utils/rowPress.js 的判定规则。
              -->
              <view
                class="txn-item"
                @click="onRowClick(t)"
                @touchstart="onRowTouchStart(t, $event)"
                @touchmove="onRowTouchMove($event)"
                @touchend="onRowTouchEnd"
                @touchcancel="onRowTouchEnd"
              >
                <!-- 多选模式的勾选框 -->
                <view v-if="selectMode" class="row-check" :class="{ on: isSelected(t.id) }">
                  <text v-if="isSelected(t.id)" class="row-check-tick">✓</text>
                </view>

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
                      待报销这里除了「待报销」本身，还可能是「不计收支」
                      （待报销必然不计收支）与用户标签、周期、组合账户 ——
                      以前这一行只有一个分类名，用户看不出它挂了什么。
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
                    ★ 待报销：金额正常显示，不加删除线（用户要求）★
                      删除线表达的是「这笔的数已经不作数了」，
                      而待报销只是「还没报销」，金额本身没变，
                      划掉反而让人以为这笔账被作废了。
                      删除线只出现在下面「已报销」的单里。
                  -->
                  <view class="amount-pending">
                    <MoneyText :cents="t.amount_cents" :type="t.type" :size="28" :weight="500" />
                  </view>
                  <text class="txn-time">{{ timeLabel(t.occurred_at) }}</text>
                </view>
              </view>

              <template #right>
                <view class="swipe-edit" @click.stop="onSwipeEdit(t)">
                  <text class="swipe-action-text">编辑</text>
                </view>
                <view class="swipe-do" :style="{ backgroundColor: primaryColor }" @click.stop="onSwipeReimburse(t)">
                  <text class="swipe-action-text">报销</text>
                </view>
                <view class="swipe-delete" style="background-color: var(--app-danger)" @click.stop="onSwipeDelete(t)">
                  <text class="swipe-action-text">删除</text>
                </view>
              </template>
            </wd-swipe-action>
          </view>
        </view>

        <!--
          ★ 底部提示语已按用户要求删除 ★
            操作方式（右滑 / 长按）在列表本身已经能试出来，
            每次进页面都挂一段说明只是噪音。
        -->
        <view class="bottom-space" />
      </view>

      <!--
        已报销：报销单卡片列表（v23）

        ★ 用户原话 ★
          「每次选择报销时，自动创建一个报销单，类似于借款人那样的界面，
           显示报销金额，实报金额，报销时间，报销笔数；
           报销返还/盈余/坏账也列入下方报销单，但不计入报销笔数。」

        ★ 卡头 / 卡身 / 明细三层 ★
          卡头：报销时间 + 到账账户（左），实报金额（右，大号）—— 这一单的结论。
          卡身：报销笔数 + 原支出合计（两行小字）—— 这一单的规模。
          明细：被报销的 N 笔（原金额划删除线）+ 派生流水（正常金额、标注不计入笔数）。
            明细里**不再**重复显示实报金额：它已经在卡头上了，
            每行再来一个就成了同一张单里四五个一样的数字（用户明确要求去掉）。

        ★ 老数据（batch_id 为空）怎么办 ★
          v23 迁移故意不回填，列表由 api/reimburse.js 按
          「报销日 + 到账账户 + 实报金额」只读地拼成历史卡片，
          isLegacy 的卡片挂一个「历史」小标，又不写库也不造单。
      -->
      <view v-else class="batch-list">
        <view v-for="b in batches" :key="b.id" class="batch-card">
          <!--
            卡头
            ★ 当前布局 ★
              左上：完整年月日
              左下：应报 + 多/少报
              右侧：实报（大号）+ 撤销按钮
            ★ 卡头不再显示到账账户和报销笔数 ★
              用户明确要求去掉；账户和笔数属于流水细节，
              卡头只留「哪天、该报多少、实报多少、差多少」四个结论。
          -->
          <view class="batch-head">
            <view class="batch-head-left">
              <view class="batch-day-row">
                <text class="batch-day">{{ dayTitle(b.day) }}</text>
                <text v-if="b.isLegacy" class="batch-legacy-tag">历史</text>
              </view>

              <!--
                ★ 左下角：应报 + 多/少报（用户要求）★
                  差额由单头的 originCents / doneCents 直接相减，
                  和右侧实报是同一组数，保证卡头自洽。
                  ★ 卡头不再显示到账账户和笔数（用户本轮要求）★
              -->
              <view class="batch-diff-row">
                <text class="batch-origin-inline">应报 ￥{{ yuan(b.originCents) }}</text>
                <text class="batch-diff" :class="'batch-diff--' + batchDiff(b).cls">
                  · {{ batchDiff(b).label }}<text v-if="batchDiff(b).cents > 0"> ￥{{ yuan(batchDiff(b).cents) }}</text>
                </text>
              </view>
            </view>
            <view class="batch-head-right">
              <view class="batch-done-row">
                <text class="batch-done-label">实报</text>
                <!-- ★ 实报金额用主题色（用户要求）★ -->
                <MoneyText
                  class="batch-done-amount"
                  :cents="b.doneCents"
                  :size="44"
                  :weight="600"
                  :color="primaryColor"
                />
              </view>

              <!--
                撤销按钮：就在实报金额下方（用户本轮要求）

                ★ 用户原话 ★
                  「『撤销本报销单』按钮，我指的是显示在实报金额下方」。

                ★ 为什么贴着实报金额 ★
                  实报金额是这张单的结论；撤销是「把这个结论推翻」，
                  两者天然是同一组。放在它正下方比放在卡尾更直接——
                  不用滑到底才能找到。

                ★ 历史单不给按钮 ★
                  它们没有真正的单头，只是按「报销日 + 账户 + 实报」
                  拼出来的只读视图 —— 撤销等于要反推一次历史操作。
              -->
              <text
                v-if="!b.isLegacy"
                class="batch-void-btn"
                :style="{ borderColor: primaryColor, color: primaryColor }"
                @click.stop="onVoidBatch(b)"
              >撤销本报销单</text>
            </view>
          </view>

          <!--
            明细：报销到账 + 被报销的原始支出

            ★ 六类结算差额流水已全局隐藏 ★
              报销坏账 / 报销盈余属于结算差额，不在卡身出现；
              差额已经由卡头「应报 · 少报/多报」表达。
              「报销到账」是真实资金流水，不属于六类，继续显示。
          -->
          <view class="batch-items">
            <!-- 报销到账（真实现金流入，保留） -->
            <view
              v-for="d in visibleDerived(b)"
              :key="d.id"
              class="txn-item txn-item-derived"
              @click="goTxnDetail(d.id)"
            >
              <TxnIcon
                :icon="d.category_icon"
                :name="d.category_name"
                :color="d.category_color"
              />

              <view class="txn-info">
                <text class="txn-name ellipsis">{{ d.category_name }}</text>
                <view v-if="badgesOf(d).length" class="txn-tag-list">
                  <text
                    v-for="badge in badgesOf(d)"
                    :key="badge.key"
                    class="txn-tag"
                    :style="{ backgroundColor: badge.bg, color: badge.color, borderColor: badge.border }"
                  >{{ badge.name }}</text>
                </view>
                <text class="txn-sub ellipsis">{{ txnSub(d) }}</text>
              </view>

              <view class="txn-right">
                <MoneyText :cents="d.amount_cents" :type="d.type" :size="28" :weight="500" />
                <text class="txn-time">{{ timeLabel(d.occurred_at) }}</text>
              </view>
            </view>

            <view
              v-for="t in b.items"
              :key="t.id"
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
                  被报销的原流水也挂徽标（本轮：所有流水都要有）
                  ★ 这里会同时显示「已报销」和「不计收支」两个徽标 ★
                    被报销的原支出 reimburse_status 已经是 2、exclude_from_stats 为 1；
                    两个徽标并排正是用户要的「它现在处在报销流程的哪一步、
                    以及它为什么没进统计」。删除线只表达「原金额不作数」，
                    和这两个状态并不重复。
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
                  ★ 只划掉原金额，不显示实报金额（用户要求）★
                    原支出这个数在报销之后就不作数了 —— 真正的影响由卡头的
                    实报金额和下面的坏账/盈余表达，所以这里只留一个划掉的数。
                    实报为空（老数据）时也照划：这张单的结论已经在卡头了。
                -->
                <text class="batch-origin-strike">¥{{ yuan(t.amount_cents) }}</text>
                <text class="txn-time">{{ timeLabel(t.occurred_at) }}</text>
              </view>
            </view>

            <!-- 单里一笔明细都没有（备份被裁过 / 明细被删光）：至少别显示成空白卡 -->
            <view v-if="b.items.length === 0 && visibleDerived(b).length === 0" class="batch-empty">
              <text class="batch-empty-text">这张单的流水已被删除</text>
            </view>
          </view>

        </view>

        <view class="bottom-space" />
      </view>
    </scroll-view>

    <!--
      报销弹层：报销金额 + 报销账户

      ★ 金额默认是待报销那一笔（或那一批）的原金额合计 ★
        用户不用改就能直接确认；改了就按差额记坏账/盈余。
      ★ 多选时显示「共 N 笔」★
        不然用户不知道自己正在报几笔。
    -->
    <wd-popup
      v-model="showSheet"
      position="bottom"
      :z-index="100"
      :safe-area-inset-bottom="true"
      custom-style="background-color: var(--app-card); border-radius: 28rpx 28rpx 0 0;"
    >
      <view class="sheet">
        <view class="sheet-head">
          <view class="sheet-head-spacer" />
          <text class="sheet-title">报销</text>
          <text class="sheet-cancel" @click="showSheet = false">取消</text>
        </view>

        <view class="sheet-body">
          <view class="sheet-row">
            <text class="sheet-label">报销笔数</text>
            <text class="sheet-value">{{ sheet.ids.length }} 笔</text>
          </view>

          <!--
            实际报销金额：用记账面板同款数字键盘输入
            ★ 不预填 ★
              原始支出合计在下方灰色提示；不输入时直接沿用原值。
          -->
          <view class="sheet-row sheet-row-amount">
            <text class="sheet-label">实际报销金额</text>
            <view class="amount-input-wrap">
              <text class="amount-symbol">¥</text>
              <text
                class="amount-display"
                :class="{ 'amount-display--empty': !sheet.amountText }"
              >{{ amountDisplay || originalAmountText }}</text>
            </view>
          </view>
          <text v-if="isAmountExpression" class="sheet-preview">= ¥{{ amountPreview }}</text>

          <!--
            ★ 差额提示（用户要求：类似「修改账户余额」弹层的风格）★
              多了 = 会记「报销盈余」（收入），少了 = 会记「报销坏账」（支出），
              相等 = 不会有差额流水。
          -->
          <view class="sheet-diff">
            <text class="sheet-diff-label">相对原支出</text>
            <text class="sheet-diff-value" :style="{ color: diffColor }">{{ diffText }}</text>
          </view>

          <!-- 报销账户 -->
          <view class="sheet-row" @click="openAccountPicker">
            <text class="sheet-label">到账账户</text>
            <view class="sheet-value-row">
              <text
                class="sheet-value"
                :style="{ color: sheet.accountId ? 'var(--app-text)' : 'var(--app-text-3)' }"
              >{{ accountName || '请选择' }}</text>
              <text class="sheet-arrow">›</text>
            </view>
          </view>
        </view>

        <view class="sheet-keyboard">
          <NumberKeyboard
            v-model="sheet.amountText"
            finish-text="确认"
            allow-empty
            @submit-amount="onKeyboardFinish"
          />
        </view>
      </view>
    </wd-popup>

    <!--
      账户选择：自绘弹层（用户本轮要求）
        「重写一下这个账户选择的面板，单选，显示图标和金额，
        用在筛选面板 / 记账面板 / 报销弹层」

      和记账面板、筛选面板用的是同一个组件，三处观感一致。
    -->
    <!--
      ★ 层级必须高于下面那个报销弹层（bug 修复）★

      ★ 用户反馈 ★
        「报销时弹层上的账户选择，现在弹不出来，修复一下，
        要注意两个弹层的层级问题」。

      ★ 两个原因★
        1. openAccountPicker 里还在读已删除的 accountActions
           → ReferenceError → 函数中断 → 面板永远不打开（已修）。
        2. 层级：报销弹层是 :z-index="100"。
           如果选择面板取默认 120 也能盖住，但这一页还有 PageNav /
             UpdateDialog(900) / AppDialog(1000) 等，留的余量不够。
           ★ 关键不是数字大小，而是**必须明确高于 100** ★
           所以这里显式写 200：高于报销弹层（100）、
           低于全局弹窗（900/1000），语义清晰。

      ★ 另一个容易踩的点：面板必须放在报销弹层**之后**（DOM 顺序）★
        两个 wd-popup 同级、z-index 不同时，z-index 大的在上面；
        但如果面板写在报销弹层之前，某些平台的层叠实现会按 DOM 顺序
        覆盖 z-index。这里放在它后面 + z-index 更大，双保险。
    -->
    <AccountPickerSheet
      v-model="showAccountPicker"
      :accounts="reimburseAccountList"
      :selected-id="sheet.accountId"
      title="选择到账账户"
      :z-index="200"
      @picked="onAccountPicked"
    />

    <!-- 待报销流水的编辑面板（右滑「编辑」打开） -->
    <TxnPanel
      v-model="showTxnPanel"
      :editing="editingTxn"
      @saved="onTxnPanelSaved"
    />

    <!-- 全局弹窗宿主 -->
    <AppDialog />

    <!-- 更新弹窗 -->
    <UpdateDialog />
  </view>
</template>

<script>
/**
 * 报销管理
 *
 * ★ 两种入口 ★
 *   单笔：右滑那一行 → 露出「报销」→ 弹层确认
 *   批量：长按任意行 → 多选 → 右上角「报销」→ 同一个弹层
 *
 * ★ 报销时到底发生什么 ★
 *   全部在 api/reimburse.js 的 reimburseTxns 里：
 *     0) 先建一张报销单（reimburse_batch）
 *     1) 记一笔「报销到账」收入进到账账户（不计收支）
 *     2) 实报 ≠ 原支出时，差额记「报销坏账」（支出）或「报销盈余」（收入）
 *     3) 把这些流水标成已报销（reimburse_status=2 + 报销日期/金额/账户）
 *     4) 上述所有流水都挂上这一单的 batch_id
 *   页面只负责收集「哪几笔 + 报了多少钱 + 报哪个账户」。
 *
 * ★ 为什么不在这里自己算差额 ★
 *   坏账/盈余的金额、分类、账户都要和台账保持唯一口径；
 *   放页面里算，换个入口（以后可能从详情页报销）就会算出两份不同的数。
 *
 * ★ 为什么「已报销」读的是单、不是流水 ★
 *   流水列表看不出「哪几笔是一次报的」。用户要的是「报销单」：
 *   一张单一个到账时间、一个实报总额、一笔笔原始支出。
 *   所以已报销 tab 用 listReimburseBatches()（单 + 单内明细），
 *   待报销 tab 仍然用 listReimburseTxns('pending')（它本来就是流水）。
 *
 * ★ 所有流水都带徽标（本轮）★
 *   用户原话：「tag 在要显示在借入/借出/报销页面的的所有流水上」。
 *   徽标的**顺序与配色规则唯一来源**是 utils/txnBadges.js，
 *   这里只负责加载标签表、把结果渲染成胶囊（和借入借出管理页同一套做法）。
 *   三处明细都要加：待报销 tab 的流水行、报销单里的派生流水行、
 *   报销单里被报销的原流水行 —— 用户说的是「所有」。
 */
import { ref, computed, reactive, watch, onMounted, onUnmounted } from 'vue'
import { onLoad, onShow, onBackPress } from '@dcloudio/uni-app'
import PageNav from '@/components/PageNav.vue'
import MoneyText from '@/components/MoneyText.vue'
import EmptyState from '@/components/EmptyState.vue'
import AppDialog from '@/components/AppDialog.vue'
import AccountPickerSheet from '@/components/AccountPickerSheet.vue'
import NumberKeyboard from '@/components/NumberKeyboard.vue'
import UpdateDialog from '@/components/UpdateDialog.vue'
import DetailSummaryIcon from '@/components/DetailSummaryIcon.vue'
import TxnIcon from '@/components/TxnIcon.vue'
import TxnPanel from '@/components/TxnPanel.vue'
import { useSettingStore } from '@/stores/setting.js'
import { useAccountStore } from '@/stores/account.js'
import { useTransactionStore } from '@/stores/transaction.js'
import { listReimburseTxns, listReimburseBatches, getReimburseSummary, reimburseTxns, voidReimburseBatch } from '@/api/reimburse.js'
import { isSettlementAdjustmentName } from '@/api/txnFilter.js'
import { listTags } from '@/api/tag.js'
import { buildTxnBadges } from '@/utils/txnBadges.js'
import { handleBackPress, pushLayer } from '@/utils/layerStack.js'
import { bindSwipeAutoClose, closeOpenSwipes } from '@/utils/swipeState.js'
import { alertDialog, confirmDialog } from '@/utils/dialog.js'
import { formatDayHeader, formatTime, toDayKey, shortDateWithYear } from '@/utils/date.js'
import { formatWanYuan, evaluateAmount } from '@/utils/money.js'
import { createRowPressController } from '@/utils/rowPress.js'

/** 汇总卡图标底色（真实 hex，用来拼 `+ '22'` 半透明） */
const ACCENT_COLOR = '#FF8F1F'

export default {
  components: { AccountPickerSheet, NumberKeyboard, PageNav, MoneyText, EmptyState, AppDialog, UpdateDialog, DetailSummaryIcon, TxnIcon, TxnPanel },
  setup() {
    const settingStore = useSettingStore()
    const accountStore = useAccountStore()
    const txnStore = useTransactionStore()

    /** 'pending' 待报销 / 'done' 已报销（按报销单） */
    const status = ref('pending')
    const loading = ref(true)
    /** 待报销 tab 的分组（按支出日期聚合后的流水） */
    const groups = ref([])
    /** 已报销 tab 的报销单列表 */
    const batches = ref([])
    const summary = ref({ pendingCount: 0, pendingAmount: 0, doneCount: 0, doneAmount: 0 })

    /** 右滑展开状态（每行一个） */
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

    /* ------------------------------------------------------ 多选 */

    const selectMode = ref(false)
    const selectedIds = ref([])

    /* ------------------------------------------------------ 报销弹层 */

    const showSheet = ref(false)
    /** 待报销流水的编辑面板（右滑「编辑」打开） */
    const showTxnPanel = ref(false)
    const editingTxn = ref(null)
    const showAccountPicker = ref(false)
    const sheet = reactive({
      ids: [],
      originCents: 0,
      amountText: '',
      accountId: ''
    })

    let ready = false

    /**
     * 标签表（用户标签徽标要用）
     *
     * ★ 为什么这一页也要加载标签 ★
     *   用户要求「tag 显示在借入/借出/报销页面的所有流水上」。
     *   流水里只存了 tag_id，标签的名字和颜色必须靠标签表反查 ——
     *   不加载的话 buildTxnBadges 查不到任何标签，徽标默默少一排，且不报错。
     */
    const tags = ref([])

    /**
     * 标签 id -> { name, color } 映射
     *
     * 与借入借出管理页 / 全部交易页同一套做法：
     * 一次建 map，避免每行都去 list 里线性 find。
     */
    const tagMap = computed(() => {
      const m = {}
      for (const t of tags.value) m[t.id] = { name: t.name, color: t.color || '' }
      return m
    })

    const pageStyle = computed(() => settingStore.cssVars)
    const primaryColor = computed(() => settingStore.primaryColor)
    const accentColor = computed(() => ACCENT_COLOR)

    const statusTabs = [
      { key: 'pending', name: '待报销' },
      { key: 'done', name: '已报销' }
    ]

    /**
     * 当前 tab 是不是空的
     *
     * ★ 两个 tab 的数据结构不同，空态判断也必须分开 ★
     *   待报销看 groups，已报销看 batches ——
     *   合并成一个布尔会在切换 tab 的瞬间误判（旧数据还在 ref 里）。
     */
    const isEmpty = computed(() =>
      status.value === 'pending' ? groups.value.length === 0 : batches.value.length === 0
    )

    const emptyTitle = computed(() =>
      status.value === 'pending' ? '没有待报销的账' : '还没有报销记录'
    )
    const emptyDesc = computed(() =>
      status.value === 'pending'
        ? '在交易详情或记账面板里勾上「待报销」，那笔就会出现在这里'
        : '报销完成之后这里会按报销单展示：实报金额、报销笔数、每一笔原始支出'
    )

    /** 到账账户名 */
    const accountName = computed(() => {
      const acc = accountStore.list.find((a) => a.id === sheet.accountId)
      return acc ? acc.name : ''
    })

    /**
     * 可选到账账户
     *
     * ★ 排除组合账户 ★
     *   报销到账是「钱真的进到某个账户」，组合账户是虚拟的
     *   （按顺序扣款、没有自己的余额），钱进不去。
     *   ★ 和记账面板的区别 ★
     *     记账的源账户可以是组合（钱从组合里出，落到某个真实账户），
     *     所以那边支出时保留组合；这里是**收款**，必须真实账户。
     */
    const reimburseAccountList = computed(() =>
      accountStore.list.filter((a) => !a.isCombo)
    )

    /**
     * 差额（分）：实报 - 原支出
     *
     * ★ 为什么单独抽出来 ★
     *   文案（多了/少了/相等）和颜色（绿/红/灰）都要用它，
     *   分两处各算一遍迟早会算出两个数。
     */
    /**
     * 实际采用金额（分）
     * 没输入时沿用原支出合计；输入了算式则按四则运算求值。
     */
    const effectiveCents = computed(() => {
      if (!String(sheet.amountText || '').trim()) return sheet.originCents
      return evaluateAmount(sheet.amountText)
    })

    /** 金额展示：纯数字补两位小数，算式原样显示 */
    const amountDisplay = computed(() => {
      const raw = String(sheet.amountText || '').trim()
      if (!raw) return ''
      if (!isAmountExpression.value) {
        const n = Number(raw)
        if (Number.isFinite(n)) return n.toFixed(2)
      }
      return raw
    })

    /** 是否是算式（开头的负号不算，报销金额本身为正） */
    const isAmountExpression = computed(() => {
      const raw = String(sheet.amountText || '').trim()
      return /[+×÷()]/.test(raw) || /-/.test(raw.slice(1))
    })

    const amountPreview = computed(() => (effectiveCents.value / 100).toFixed(2))

    /** 没输入时的灰色占位符：显示原支出合计 */
    const originalAmountText = computed(() => (sheet.originCents / 100).toFixed(2))

    const diffCents = computed(() => effectiveCents.value - sheet.originCents)

    /**
     * 差额提示（与「修改账户余额」弹层同一套写法）
     *
     * ★ 实时告诉用户「这一报会发生什么」★
     *   用户改金额时最怕「不知道多报/少报会怎么记」，
     *   这里提前把结果说清楚，确认前就能想明白。
     */
    const diffText = computed(() => {
      const d = diffCents.value
      if (d === 0) return '刚好相等'
      const value = (Math.abs(d) / 100).toFixed(2)
      return d > 0 ? `多了 ¥${value}` : `少了 ¥${value}`
    })

    /** 差额颜色：多了绿（收入）、少了红（损失）、相等灰 */
    const diffColor = computed(() => {
      const d = diffCents.value
      if (d === null || d === 0) return 'var(--app-text-3)'
      return d > 0 ? 'var(--app-income, #07C160)' : 'var(--app-danger)'
    })

    /* ------------------------------------------------------ 工具 */

    /**
     * 分 → 「123.45」字符串
     *
     * ★ 页面里只保留这一处金额格式化 ★
     *   卡片头、卡身、明细的删除线金额都是纯文本（不是 MoneyText），
     *   各写一句 (x/100).toFixed(2) 的话，以后改精度就要满页面找。
     */
    function yuan(cents) {
      return formatWanYuan(cents)
    }

    /**
     * 报销单卡头日期
     *
     * ★ 用户要求显示完整年月日 ★
     *   以前复用 formatDayHeader()，会显示「今天 · 11月18日 周三」——
     *   报销单是历史凭证，年份不能省；「今天/昨天」也会随时间变化，
     *   不适合当单据抬头。这里直接按 day 字符串拼「YYYY年M月D日」。
     */
    function dayTitle(day) {
      if (!day) return '未记录日期'
      const [y, m, d] = String(day).split('-')
      if (!y || !m || !d) return String(day)
      return `${y}年${Number(m)}月${Number(d)}日`
    }

    /**
     * 卡头差额（应报 vs 实报）
     *
     * ★ 为什么在页面算，而不是让 API 返回 ★
     *   单头已经有 originCents / doneCents 两个权威数字，
     *   差额只是它们的减法；API 里再存一份反而多一个可能不同步的字段。
     */
    function batchDiff(b) {
      const diff = (Number(b && b.doneCents) || 0) - (Number(b && b.originCents) || 0)
      if (diff === 0) return { label: '无差额', cents: 0, cls: 'even' }
      return diff < 0
        ? { label: '少报', cents: -diff, cls: 'bad' }
        : { label: '多报', cents: diff, cls: 'good' }
    }

    /**
     * 卡身仍保留的派生流水
     *
     * 六类结算差额（坏账/盈余）已经全局隐藏；
     * 「报销到账」是真实的现金流入，不属于那六类，继续显示，
     * 用户才能核对该单到账的金额。
     */
    function visibleDerived(b) {
      return (b && Array.isArray(b.derived) ? b.derived : [])
        .filter((d) => !isSettlementAdjustmentName(d.category_name))
    }

    /** 副标题：时间 · 账户 */
    /**
     * 报销流水的副标题：账户 · 日期 · 时间
     *
     * ★ 账户名放最前（用户本轮第 3 条）★
     *   与借出/借入页同一口径：三个页面的流水副标题长得一样。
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
     *   同一个函数每行会被调用两次；这一页已报销 tab 一屏可能铺着
     *   好几张单、每张单又有 N 笔明细，重复计算很没必要。
     *   做成 computed：groups / batches / tags / 主题色任一变化时整体重算一次，
     *   模板取的是 map 里现成的数组，渲染多少次都不再算。
     *
     * ★ 三处明细一次性收进来 ★
     *   待报销的 g.list、报销单里的 b.items（被报销的原流水）、
     *   b.derived（报销到账/坏账/盈余）—— 用户要求「所有流水」都有徽标。
     *   用 id 当 key 是安全的：一笔流水只会出现在其中一个位置。
     */
    const badgeMap = computed(() => {
      const m = {}
      const put = (t) => {
        if (t && t.id) {
          m[t.id] = buildTxnBadges(t, {
            primaryColor: primaryColor.value,
            tagMap: tagMap.value
          })
        }
      }
      for (const g of groups.value) for (const t of g.list || []) put(t)
      for (const b of batches.value) {
        for (const t of b.items || []) put(t)
        for (const d of b.derived || []) put(d)
      }
      return m
    })

    /**
     * 取一笔流水的徽标（模板里用）
     *
     * 顺序与配色规则唯一来源是 utils/txnBadges.js，本页不参与判断；
     * 这里只负责从缓存里取，拿不到时给空数组（模板的 .length 才不会报错）。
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

    /**
     * 把流水按日期分组
     *
     * ★ 待报销用支出日期 ★
     *   待报销关心「什么时候花的」；已报销已经按报销单展示了，
     *   所以这个函数现在只服务待报销 tab。
     */
    function groupBy(list, dayField) {
      const map = new Map()
      for (const t of list) {
        const day = t[dayField] || ''
        if (!map.has(day)) {
          map.set(day, { day, title: day ? formatDayHeader(day) : '未记录日期', list: [] })
        }
        map.get(day).list.push(t)
      }
      return Array.from(map.values())
    }

    /* ------------------------------------------------------ 数据 */

    async function load() {
      loading.value = true
      try {
        await accountStore.load()
        /*
         * ★ 标签表和账单一起查（本轮：所有流水都要显示用户标签徽标）★
         *   四个查询互不依赖，并进同一个 Promise.all。
         *   ★ 标签查失败不能拖垮整页 ★
         *     报销单才是主体，标签只影响一排小胶囊，
         *     所以单独 catch 成空数组（徽标里只是少「用户标签」那几项）。
         */
        const [pending, batchList, sum, tagList] = await Promise.all([
          listReimburseTxns('pending'),
          /*
           * ★ 只有已报销 tab 需要单 ★
           *   待报销 tab 用不到它，但两个一起查能少一次切换 tab 时的白屏；
           *   数据量小（默认最多 300 单），代价可以接受。
           */
          listReimburseBatches(),
          getReimburseSummary(),
          listTags().catch(() => [])
        ])
        tags.value = tagList || []
        summary.value = sum
        batches.value = batchList || []

        if (status.value === 'pending') {
          groups.value = groupBy(pending, 'occurred_day')
        } else {
          groups.value = []
        }

        // 清掉已经不存在的行的右滑状态，避免状态泄漏
        const alive = new Set((groups.value || []).flatMap((g) => g.list.map((t) => t.id)))
        Object.keys(swipeStates).forEach((id) => {
          if (!alive.has(id)) delete swipeStates[id]
        })
      } catch (e) {
        console.warn('[reimburse] 加载失败:', e && e.message)
        groups.value = []
        batches.value = []
      } finally {
        loading.value = false
      }
    }

    function switchStatus(key) {
      if (status.value === key) return
      status.value = key
      exitSelectMode()
      load()
    }

    /* ------------------------------------------------------ 多选 */

    function toggleSelectMode() {
      if (selectMode.value) exitSelectMode()
      else {
        selectMode.value = true
        selectedIds.value = []
      }
    }

    function exitSelectMode() {
      selectMode.value = false
      selectedIds.value = []
    }

    function isSelected(id) {
      return selectedIds.value.includes(id)
    }

    /** 点行：多选模式切换勾选；否则进详情 */
    function onRowClick(t) {
      // 长按刚成立时平台补发的那次 click 要忽略（否则刚选中就被取消）
      if (rowPress.clickBlocked()) return
      if (!selectMode.value) {
        goTxnDetail(t.id)
        return
      }
      toggleSelect(t.id)
    }

    function toggleSelect(id) {
      const idx = selectedIds.value.indexOf(id)
      if (idx >= 0) selectedIds.value.splice(idx, 1)
      else selectedIds.value.push(id)
    }

    /** 长按成立：进入多选并选中这一行（判定见 utils/rowPress.js） */
    function onRowLongPress(t) {
      if (!selectMode.value) {
        selectMode.value = true
        selectedIds.value = []
      }
      if (!isSelected(t.id)) toggleSelect(t.id)
      try {
        uni.vibrateShort({ type: 'light' })
      } catch (e) {}
    }

    /*
     * 行手势闸门（长按进多选）
     *
     * ★ 用户反馈「滑动时容易误触多选」★
     *   平台的 @longpress 只要求「按下 350ms + 移动不超过 10px」，
     *   滑列表起步阶段的手指位移和停顿都很容易落在判定内，
     *   于是滑一下就进了多选。
     *   判定规则与「全部交易」页共用 utils/rowPress.js
     *   （450ms + 12px 容差 + 滚动抑制 + 多指忽略 + 长按后屏蔽 click）。
     */
    const rowPress = createRowPressController({ onLongPress: onRowLongPress })

    function onListScroll() {
      rowPress.onScroll()
    }

    const onRowTouchStart = (t, e) => rowPress.onTouchStart(t, e)
    const onRowTouchMove = (e) => rowPress.onTouchMove(e)
    const onRowTouchEnd = () => rowPress.onTouchEnd()

    /** 批量报销：把所有选中行打开弹层 */
    function onBatchReimburse() {
      if (selectedIds.value.length === 0) {
        uni.showToast({ title: '先勾选要报销的流水', icon: 'none' })
        return
      }
      const all = (groups.value || []).flatMap((g) => g.list)
      const picked = all.filter((t) => selectedIds.value.includes(t.id))
      openSheet(picked)
    }

    /* ------------------------------------------------------ 报销弹层 */

    /** 右滑单笔报销 */
    function onSwipeReimburse(t) {
      if (swipeStates[t.id]) swipeStates[t.id] = 'close'
      openSheet([t])
    }

    /** 右滑编辑：打开记账面板修改这笔待报销流水 */
    function onSwipeEdit(t) {
      if (selectMode.value) return
      swipeStates[t.id] = 'close'
      editingTxn.value = t
      showTxnPanel.value = true
    }

    /** 右滑删除：确认后删除这笔待报销流水 */
    async function onSwipeDelete(t) {
      if (selectMode.value) return
      // 点删除立即收起右滑，再弹确认框
      swipeStates[t.id] = 'close'
      const ok = await confirmDialog({
        title: '删除这笔待报销流水？',
        content: '删除后这笔支出不再出现在报销列表里，交易记录会一并移除。',
        confirmText: '删除',
        danger: true
      })
      if (!ok) return
      try {
        await txnStore.remove(t.id)
        await load()
        uni.showToast({ title: '已删除', icon: 'success' })
      } catch (e) {
        await alertDialog({ title: '删除失败', content: e.message || '请稍后重试' })
      }
    }

    /** 记账面板保存后刷新列表 */
    function onTxnPanelSaved() {
      showTxnPanel.value = false
      editingTxn.value = null
      load()
    }

    function openSheet(list) {
      if (!list || list.length === 0) return
      const originCents = list.reduce((a, t) => a + (Number(t.amount_cents) || 0), 0)
      sheet.ids = list.map((t) => t.id)
      sheet.originCents = originCents
      // 不预填：下方灰色显示原支出合计，不输入新值时直接沿用
      sheet.amountText = ''
      // 默认账户沿用上一次选的；没有就用第一个真实账户
      if (!sheet.accountId) {
        const firstReal = accountStore.list.find((a) => !a.isCombo)
        sheet.accountId = firstReal ? firstReal.id : ''
      }
      showSheet.value = true
    }

    function openAccountPicker() {
      /*
       * ★ 必须用真实列表判空（bug 修复）★
       *   上一版换成自绘面板时删掉了 accountActions，
       *   但这里还在读 accountActions.value.length ——
       *   运行时直接 ReferenceError，函数从中断，
       *   showAccountPicker 永远不会置 true，表现就是「弹不出来」。
       */
      if (reimburseAccountList.value.length === 0) {
        uni.showToast({ title: '请先添加账户', icon: 'none' })
        return
      }
      showAccountPicker.value = true
    }

    /**
     * 选中到账账户
     *
     * ★ 回参从 { index } 变成整条账户对象（本轮改动）★
     *   原来按下标回查列表，选项顺序一变就会选错账户。
     *   自绘面板直接回传对象，不再有下标依赖。
     */
    function onAccountPicked(acc) {
      if (acc) sheet.accountId = acc.id
      showAccountPicker.value = false
    }

    /** 键盘「确认」：空输入沿用原支出，算式非法则拦下 */
    function onKeyboardFinish(value) {
      if (value === -1) {
        uni.showToast({ title: '算式括号不匹配', icon: 'none' })
        return
      }
      if (String(sheet.amountText || '').trim() && !evaluateAmount(sheet.amountText)) {
        uni.showToast({ title: '请输入有效金额', icon: 'none' })
        return
      }
      onConfirmReimburse()
    }

    async function onConfirmReimburse() {
      const typed = String(sheet.amountText || '').trim()
      const cents = effectiveCents.value
      if (typed && !cents) {
        uni.showToast({ title: '请输入有效金额', icon: 'none' })
        return
      }
      if (!cents) {
        uni.showToast({ title: '请输入报销金额', icon: 'none' })
        return
      }
      if (!sheet.accountId) {
        uni.showToast({ title: '请选择到账账户', icon: 'none' })
        return
      }

      try {
        const r = await reimburseTxns({
          ids: sheet.ids,
          totalCents: cents,
          accountId: sheet.accountId,
          day: toDayKey()
        })
        showSheet.value = false
        exitSelectMode()
        uni.$emit('txn:changed')

        /*
         * 差额要说清楚
         *
         * ★ 为什么不让 API 弹窗 ★
         *   它是纯数据层，塞 toast/alert 以后复用就麻烦。
         *   这里根据返回的坏账/盈余金额自己拼一句话。
         */
        let msg = '已报销'
        if (r.badDebtCents > 0) msg = `已报销，坏账 ¥${(r.badDebtCents / 100).toFixed(2)}`
        else if (r.surplusCents > 0) msg = `已报销，盈余 ¥${(r.surplusCents / 100).toFixed(2)}`
        uni.showToast({ title: msg, icon: 'none', duration: 2000 })

        await load()
      } catch (e) {
        await alertDialog({ title: '报销失败', content: e.message || '请稍后重试' })
      }
    }

    /* ------------------------------------------------ 撤销报销 */

    /*
     * 撤销一张报销单（用户本轮要求）
     *
     * ★ 流程 ★
     *   点「撤销」→ 弹窗确认 → 确认后调 voidReimburseBatch →
     *   重新 load() 让卡片消失、待报销列表恢复。
     *
     * ★ 为什么要确认弹窗、而且用危险色 ★
     *   这个动作不可撤销地删掉三笔派生流水（虽然有软删除兜底），
     *   并且把 N 笔账退回未报销状态。用户手滑点到的代价是把一单账拆了，
     *   所以必须拦一道。
     *
     * ★ 弹窗正文要把「会发生什么」写清楚 ★
     *   不能只写「确定撤销吗」。用户真正想确认的是：
     *   我这几笔会去哪儿？钱会不会少？
     *   所以正文写：删掉到账/盈余/坏账三笔，N 笔流水退回未报销、金额不变。
     */
    async function onVoidBatch(b) {
      if (!b || b.isLegacy) return

      /*
       * ★ 确认框只留一句话（用户本轮要求）★
       *   用户原话：「撤销确认面板只显示确认撤销这次报销？
       *   多余文字不要显示」。
       *   之前正文里列了「删哪几笔 / 退回几笔 / 钱会被扣掉」三行，
       *   用户觉得啰嗦。现在正文留空，只留标题问句。
       */
      const ok = await confirmDialog({
        title: '确认撤销这次报销？',
        content: '',
        confirmText: '撤销',
        cancelText: '再想想',
        danger: true
      })
      if (!ok) return

      try {
        const r = await voidReimburseBatch(b.id)
        uni.showToast({
          title: `已撤销，${r.restoredItems} 笔退回待报销`,
          icon: 'none',
          duration: 2000
        })
        await load()
      } catch (e) {
        await alertDialog({ title: '撤销失败', content: e.message || '请稍后重试' })
      }
    }

    /*
     * 弹层登记到弹层栈
     *
     * ★ 不登记的话侧滑返回会直接退出整个页面 ★
     *   用户只是想关掉「报销」弹层，结果回到了「我的」页 ——
     *   这个坑在记账面板、账户选择等所有自绘弹层上都踩过。
     */
    let unregisterSheet = null
    watch(showSheet, (open) => {
      if (open) {
        if (!unregisterSheet) {
          unregisterSheet = pushLayer(() => { showSheet.value = false }, 'reimburseSheet')
        }
        return
      }
      if (unregisterSheet) {
        unregisterSheet()
        unregisterSheet = null
      }
    })

    let unregisterAccountSheet = null
    watch(showAccountPicker, (open) => {
      if (open) {
        if (!unregisterAccountSheet) {
          unregisterAccountSheet = pushLayer(() => { showAccountPicker.value = false }, 'reimburseAccount')
        }
        return
      }
      if (unregisterAccountSheet) {
        unregisterAccountSheet()
        unregisterAccountSheet = null
      }
    })

    function goBack() {
      // 多选模式里点返回先退出多选，而不是直接退页面
      if (selectMode.value) {
        exitSelectMode()
        return
      }
      uni.navigateBack()
    }

    onLoad(async () => {
      if (!settingStore.loaded) await settingStore.load()
      await load()
      ready = true
    })

    onShow(async () => {
      settingStore.syncSystemTheme()
      if (ready) await load()
    })

    onBackPress(() => {
      // 弹层优先：同时存在弹层和右滑时，先收最上层弹层
      if (handleBackPress()) return true
      if (closeOpenSwipes(swipeStates)) return true
      if (selectMode.value) {
        exitSelectMode()
        return true
      }
      return false
    })

    // 页面离开时清掉手势闸门里可能还挂着的长按计时器
    onUnmounted(() => {
      rowPress.dispose()
    })

    return {
      settingStore, status, loading, groups, batches, summary, isEmpty,
      pageStyle, primaryColor, accentColor, statusTabs, emptyTitle, emptyDesc,
      swipeStates, selectMode, selectedIds,
      showSheet, showTxnPanel, editingTxn, showAccountPicker, sheet, accountName, reimburseAccountList, diffText, diffColor,
      amountDisplay, isAmountExpression, amountPreview, originalAmountText,
      // badgesOf：徽标由 utils/txnBadges.js 统一构建（顺序固定），本页只注入主题色与标签表
      badgesOf, txnSub, timeLabel, goTxnDetail, formatTime, yuan, dayTitle, batchDiff, visibleDerived,
      switchStatus, toggleSelectMode, isSelected, onRowClick, onRowLongPress,
      // 行手势（长按进多选）—— 见 utils/rowPress.js
      onRowTouchStart, onRowTouchMove, onRowTouchEnd, onListScroll,
      onVoidBatch,
      onBatchReimburse, onSwipeReimburse, onSwipeEdit, onSwipeDelete, onTxnPanelSaved,
      openAccountPicker, onAccountPicked,
      onConfirmReimburse, onKeyboardFinish, goBack
    }
  }
}
</script>

<style scoped>
.page-scroll {
  padding: 0 32rpx;
}

/* 右上角文字按钮 */
.nav-done {
  font-size: 28rpx;
  color: var(--app-primary);
  padding: 8rpx 4rpx;
}

/* 汇总卡 */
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

/* 待报销 / 已报销：外观全部来自全局 .seg-toggle，这里只补间距 */
.status-toggle {
  margin: 24rpx 0 8rpx;
}

/* ------------------------------------------------------- 分组列表 */

.group-list {
  display: flex;
  flex-direction: column;
  gap: 20rpx;
  margin-top: 16rpx;
}

.day-title {
  font-size: 24rpx;
  color: var(--app-text-3);
  padding: 0 8rpx 10rpx;
}

.day-card {
  background-color: var(--app-card);
  border-radius: 20rpx;
  overflow: hidden;
  box-shadow: var(--app-shadow);
}

.txn-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 16rpx 24rpx;
}

/* 与首页 / 全部交易 / 详情页同一套：内缩 + 淡色分隔线 */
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

/* 多选勾选框 */
.row-check {
  width: 36rpx;
  height: 36rpx;
  border-radius: 50%;
  border: 2rpx solid var(--app-line);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.row-check.on {
  background-color: var(--app-primary);
  border-color: var(--app-primary);
}

.row-check-tick {
  font-size: 22rpx;
  color: #ffffff;
  line-height: 1;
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
 *   这一排胶囊必须和首页 / 全部交易页长得一模一样，
 *   否则同一笔账换个页面颜色、圆角、字号就变了。
 *   两处样式各自 scoped，没法共享，只能同步复制；
 *   改这里时请顺手看一眼 pages/txn/list.vue 的 .txn-tag-list / .txn-tag
 *   （那边是范本，这边是副本）。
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
 *   这里写的是「标签没设颜色」时的中性灰兜底，与 utils/txnBadges.js
 *   对无颜色标签返回的那一套（--app-text-2 / --app-card-2）一致。
 *   ★ 全部走 CSS 变量 ★
 *     深浅色模式由变量自己切换，这一页不写死任何色值。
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

/* 待报销：金额正常显示（不划删除线） */
.amount-pending {
  display: flex;
  align-items: baseline;
}

.txn-time {
  font-size: 20rpx;
  color: var(--app-text-3);
  font-variant-numeric: tabular-nums;
}

/* 右滑「报销」按钮 */
.swipe-do {
  width: 140rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
}

.swipe-edit,
.swipe-delete {
  width: 120rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
}

.swipe-edit {
  background-color: var(--app-text-3);
}

.swipe-action-text {
  font-size: 26rpx;
  color: #ffffff;
}

/* ---------------------------------------------------- 报销单卡片 */

.batch-list {
  display: flex;
  flex-direction: column;
  gap: 20rpx;
  margin-top: 16rpx;
}

/*
 * 一张报销单 = 卡头 + 卡身 + 明细
 *
 * ★ 形制照借入借出管理页的人员分组 ★
 *   卡头用浅一层底（--app-card-2），明细用卡片底色，圆角套着 ——
 *   用户说的「类似于借款人那样的界面」就是这个意思：
 *   一块区域里先把「结论」给出来，下面才是支撑这个结论的流水。
 */
/*
 * 报销单卡片
 *
 * ★ 为什么加一圈描边（用户本轮第 6 条：卡片和背景融为一体）★
 *   浅色下 --app-card（纯白）与页面底色 --app-bg（#F7F8FA）都是近白，
 *   只靠 --app-shadow 那点柔光分不出边界；补 1rpx --app-line 描边后，
 *   深浅色模式下轮廓都清楚（阴影负责层次，描边负责轮廓）。
 */
.batch-card {
  background-color: var(--app-card);
  border: 1rpx solid var(--app-line);
  border-radius: 20rpx;
  overflow: hidden;
  box-shadow: var(--app-shadow);
}

/*
 * 报销单卡头（应报 / 实报那一块）：主题色渐变
 *
 * ★ 用户本轮第 1 条指定的就是这一块 ★
 *   用户原话「报销管理已报销的这个应报实报这个交易上方的面板」——
 *   不是顶部汇总卡，而是每张单的卡头。


 */
.batch-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
  padding: 20rpx 24rpx;
  /*
   * ★ 颜色走 --app-subhead-bg（用户本轮第 3 条）★
   *   深色下是平铺的中性灰（不是渐变），与下方交易记录的黑有区分度；
   *   浅色下仍是白底泛主题色的渐变。
   *   具体取值见 utils/theme.js 的 buildCssVars。
   */
  background: var(--app-subhead-bg);
}

.batch-head-left {
  display: flex;
  flex-direction: column;
  gap: 6rpx;
  min-width: 0;
  flex: 1;
}

.batch-day-row {
  display: flex;
  align-items: center;
  gap: 10rpx;
  min-width: 0;
}

/* 报销时间：卡头第一行，字号和流水列表的日期条一致 */
.batch-day {
  font-size: 28rpx;
  font-weight: 500;
  color: var(--app-text);
}

/*
 * 「历史」小标：v23 之前报销的单没有 batch_id，是列表按
 * 「报销日 + 到账账户 + 实报金额」只读拼出来的。
 * 标出来是为了诚实 —— 这些单的笔数/金额口径和老数据完全一致，
 * 但它们的「单」是展示层兜底，不是库里真有一行。
 */
.batch-legacy-tag {
  font-size: 20rpx;
  line-height: 1;
  padding: 4rpx 10rpx;
  border-radius: 8rpx;
  color: var(--app-text-3);
  background-color: var(--app-card);
  flex-shrink: 0;
}

/*
 * 到账账户 + 报销笔数同一行
 *
 * ★ 为什么笔数并到账户后面（用户本轮第 6 条）★
 *   用户原话「报销笔数直接显示在账户后面 · X 笔」。
 *   笔数和账户同属「这单的抬头信息」，各占一行只是浪费高度。
 */
/*
 * 卡头左下角：应报 + 多/少报
 *
 * ★ 为什么单独一行 ★
 *   用户要求「左下角显示应报、多/少报金额」。
 *   应报和差额是同一组数（该报多少、差多少），必须放在一起。
 */
.batch-diff-row {
  display: flex;
  align-items: baseline;
  gap: 10rpx;
  flex-wrap: wrap;
}

.batch-origin-inline {
  font-size: 22rpx;
  color: var(--app-text-3);
  font-variant-numeric: tabular-nums;
}

.batch-diff {
  font-size: 22rpx;
  font-variant-numeric: tabular-nums;
}

/* 少报是损失，用危险色；多报是好事，用主题色；刚好持平用次要色 */
.batch-diff--bad {
  color: var(--app-danger);
}

.batch-diff--good {
  color: var(--app-primary);
}

.batch-diff--even {
  color: var(--app-text-3);
}

/* 卡头右列：实报（大号）与撤销按钮 */
.batch-head-right {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2rpx;
  flex-shrink: 0;
}

/*
 * 撤销按钮：紧贴在实报金额下方（用户本轮要求）
 *
 * ★ margin-top 为什么是 8rpx ★
 *   它是右列的第三个子元素（应报已移到左列），
 *   gap 只有 2rpx（给实报字与金额用的），
 *   不加一点距离会和实报金额贴成一块。
 *
 * 对照 pages/loan/manage.vue 的 .settle-btn：
 *   font-size 22rpx、padding 6rpx 18rpx、border-radius 14rpx、
 *   1rpx 描边、透明底。颜色由模板内联传入。
 *
 * 对照 pages/loan/manage.vue 的 .settle-btn：
 *   font-size 22rpx、padding 6rpx 18rpx、border-radius 14rpx、
 *   1rpx 描边、透明底。
 *   颜色由模板内联传入（主题色）。
 */
.batch-void-btn {
  font-size: 22rpx;
  line-height: 1;
  padding: 6rpx 18rpx;
  border-radius: 14rpx;
  border: 1rpx solid;
  background-color: transparent;
  white-space: nowrap;
  margin-top: 8rpx;
}

/* 「实报」二字 + 金额同一行，字在钱前面 */
.batch-done-row {
  display: flex;
  align-items: baseline;
  gap: 6rpx;
}

.batch-done-label {
  font-size: 22rpx;
  color: var(--app-text-3);
  flex-shrink: 0;
}

/* 明细容器：卡片底色，无内边距（行自己带） */
.batch-items {
  display: flex;
  flex-direction: column;
}

/*
 * 被报销的原始支出：只显示划掉的原金额
 *
 * ★ 为什么不是 MoneyText ★
 *   MoneyText 是所有金额的统一出口，给它加删除线开关会污染其它调用点。
 *   这里是一个纯文本 + text-decoration，符号规则固定为 ¥ 金额，
 *   因为「划过」的数不该再带 +/- 号（那会让人以为它还在算收支）。
 *
 * ★ 为什么不显示实报金额（用户明确要求）★
 *   实报金额是整张单的结论，已经写在卡头（大号数字）上了；
 *   明细里每行再挂一个实报金额，同一张单里会出现四五个一样的数，
 *   而且那几行原本是一笔笔独立的支出，各自并没有「实报多少」这个属性。
 */
.batch-origin-strike {
  font-size: 26rpx;
  color: var(--app-text-3);
  text-decoration: line-through;
  font-variant-numeric: tabular-nums;
}

/* 派生流水那一行：整行略微退后一档，视觉上从属于这张单 */
/*
 * 派生流水（报销到账 / 盈余 / 坏账）
 *
 * ★ 底色和普通流水一致（本轮用户第 1 条）★
 *   用户原话「底色与正常流水一致，不要灰色」。
 *   以前给了一档 --app-card-2 的浅灰，本意是「这行不是普通支出」，
 *   但同一张单里一半灰一半白，反而像加载中的占位行。
 *   现在只靠分类名（报销到账/盈余/坏账）和金额颜色区分，底色统一。
 */
.txn-item-derived {
  background-color: var(--app-card);
}

/* 单里没有明细时的兜底（明细被删光 / 备份被裁过） */
.batch-empty {
  padding: 24rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.batch-empty-text {
  font-size: 22rpx;
  color: var(--app-text-3);
}

/* ------------------------------------------------------- 报销弹层 */

.sheet {
  padding-bottom: 12rpx;
  max-height: 92vh;
  display: flex;
  flex-direction: column;
}

.sheet-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 24rpx 32rpx 12rpx;
}

/* 左侧占位，让标题居中；取消在右上角 */
.sheet-head-spacer {
  width: 80rpx;
  flex-shrink: 0;
}

.sheet-title {
  font-size: 32rpx;
  font-weight: 600;
  color: var(--app-text);
}

.sheet-cancel {
  width: 80rpx;
  text-align: right;
  font-size: 28rpx;
  color: var(--app-text-3);
  flex-shrink: 0;
}

.sheet-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 32rpx;
}

.sheet-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 96rpx;
  border-bottom: 1rpx solid var(--app-line);
  gap: 16rpx;
}

.sheet-row:last-child {
  border-bottom: none;
}

.sheet-label {
  font-size: 28rpx;
  color: var(--app-text-2);
  flex-shrink: 0;
}

.sheet-value {
  font-size: 28rpx;
  color: var(--app-text);
}

.sheet-value-row {
  display: flex;
  align-items: center;
  gap: 8rpx;
  min-width: 0;
}

.sheet-arrow {
  font-size: 32rpx;
  color: var(--app-text-3);
}

/* 实际报销金额：和上面两行同一种「左标签 / 右数值」排版 */
.sheet-row-amount {
  align-items: center;
}

.amount-input-wrap {
  display: flex;
  align-items: baseline;
  justify-content: flex-end;
  gap: 6rpx;
  flex: 1;
  min-width: 0;
}

.amount-symbol {
  font-size: 28rpx;
  color: var(--app-text-2);
  flex-shrink: 0;
}

/*
 * 金额展示（数字键盘输入）
 * ★ 右对齐 + 34rpx ★
 *   和上方「报销笔数」的数字落在同一列，视线不用来回找。
 */
.amount-display {
  flex: 1;
  min-width: 0;
  font-size: 34rpx;
  font-weight: 600;
  color: var(--app-text);
  text-align: right;
  font-variant-numeric: tabular-nums;
  word-break: break-all;
}

/* 没输入时把原支出合计作为灰色占位符显示 */
.amount-display--empty {
  color: var(--app-text-3);
  font-weight: 400;
}

.sheet-preview {
  display: block;
  margin-top: 4rpx;
  text-align: right;
  font-size: 22rpx;
  color: var(--app-text-3);
}

/* 数字键盘：底部安全区 + 与卡片同宽 */
.sheet-keyboard {
  flex-shrink: 0;
  background-color: var(--app-card-2);
}

/* 差额提示：与「修改账户余额」弹层同一套排版（左说明 / 右彩色差值） */
.sheet-diff {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20rpx 0 8rpx;
}

.sheet-diff-label {
  font-size: 24rpx;
  color: var(--app-text-3);
}

.sheet-diff-value {
  font-size: 26rpx;
  font-weight: 500;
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
