<template>
  <view class="app-page" :class="settingStore.wotClass" :style="pageStyle">
    <AppHeader @avatar-click="goProfile">
      <template #right>
        <HeaderAction @action-click="goAddAccount">添加账户</HeaderAction>
      </template>
    </AppHeader>

    <scroll-view class="page-scroll" scroll-y>
      <!-- 总资产 + 趋势（同一个面板） -->
      <view class="asset-card">
        <!--
          概览：上面是净资产大数字，下面一行三格「总资产 / 负债 / 应收」。

          ★ 为什么不给大数字加「净资产」这三个字 ★
            用户明确要求删掉 —— 几个金额一起看，中间那个大字
            天然就是「主数」，再加标题反而显得啰嗦。
            下面的小字已经让用户对出大数是什么。

          ★ 三个数的口径 ★
            总资产 = 计入资产的账户正余额之和
            负  债 = 账户负余额绝对值之和 + **未归还的借入**
            净资产 = 总资产 - 负债
          全部来自 accountStore（后台一次并发算出来，
          见 api/account.js 的 getAssetOverview），
          所以几块数字永远自洽，不会出现「负债 0、净资产却是负的」。

          ★ 应收为什么单独一栏、不进净资产 ★
            借出的钱已经从账户余额里扣掉了，把它加回总资产
            等于「借出去的钱还当自己的钱」，净资产会虚高。
            但它确实是可收回的钱，用户有权看到 —— 于是放在
            「负债」后面单独显示。文案只写「应收」两个字，
            不带「借出」「不计入净资产」等附加说明（用户要求简洁）。
            净资产口径一个字都没变：net = 总资产 - 负债。

          ★ 借入为什么要算进负债 ★
            借来的钱进了真实账户（已计入总资产），
            但它同时是一笔要还的债；不算进负债，净资产会凭空多出这一笔。
            算的是净额（借入 - 借款归还），还清后负债自动回落。

          ★ 信用卡 / 网络借贷怎么进负债 ★
            不靠类型判断，靠余额正负：这两类账户的初始余额
            默认就是负数（新建时输入框前有固定的 `-`），
            于是自动落进「负余额绝对值之和」里。
            以后再加新的欠钱类型，这边一个字都不用改。
        -->
        <view class="asset-overview">
          <MoneyText
            :cents="accountStore.netAssets"
            :size="56"
            :weight="600"
            color="var(--app-text)"
          />

          <view class="asset-sub-row">
            <view class="asset-sub-item">
              <text class="asset-sub-label">总资产</text>
              <MoneyText
                :cents="accountStore.totalAssets"
                :size="24"
                :weight="500"
                color="var(--app-text-2)"
              />
            </view>
            <view class="asset-sub-divider" />
            <view class="asset-sub-item">
              <text class="asset-sub-label">负债</text>
              <MoneyText
                :cents="accountStore.totalDebt"
                :size="24"
                :weight="500"
                color="var(--app-text-2)"
              />
            </view>
            <view class="asset-sub-divider" />
            <!--
              ★ 应收放在「负债」后面 ★
                用户要求「负债后方显示应收」，并且文案只保留「应收」两个字
                （不要「借出」、不要「不计入净资产」这类附加说明）——
                总览要简洁，口径解释放在代码注释和文档里就够。
                它单独一栏、不参与净资产：借出的钱已经从余额里扣掉了，
                加回资产等于「借出去的钱还当自己的钱」。
                颜色用 --app-text-2 中性色：应收既不是资产也不是负债，
                红色/主题色会让人误以为它改变了净资产。
            -->
            <view class="asset-sub-item">
              <text class="asset-sub-label">应收</text>
              <MoneyText
                :cents="accountStore.netReceivable"
                :size="24"
                :weight="500"
                color="var(--app-text-2)"
              />
            </view>
          </view>
        </view>

        <!-- 总资产趋势：每次总资产变化打一个点 -->
        <view class="asset-trend">
          <view class="trend-head">
            <text class="trend-title">趋势图</text>
            <view class="trend-tabs">
              <text
                v-for="r in ranges"
                :key="r.months"
                class="trend-tab"
                :class="{ active: trendRange === r.months }"
                @click="switchRange(r.months)"
              >{{ r.label }}</text>
            </view>
          </view>

          <!-- 图表外层：横向出血，让曲线不被卡片内边距挤窄 -->
          <view class="trend-chart">
            <SmoothLineChart
              :points="trendPoints"
              :color="primaryColor"
              :height="150"
              :format-amount="formatAmount"
            />
          </view>
        </view>
      </view>

      <!-- 账户分组列表 -->
      <view v-if="accountStore.grouped.length === 0" class="empty-wrap">
        <EmptyState
          emoji="💳"
          title="还没有账户"
          desc="添加现金、银行卡或支付宝账户"
          action-text="添加账户"
          @action="goAddAccount"
        />
      </view>

      <view v-for="group in accountStore.grouped" :key="group.key" class="group">
        <view class="group-head">
          <view class="group-title-wrap">
            <view class="section-accent" :style="{ backgroundColor: primaryColor }" />
            <text class="group-title">{{ group.name }}</text>
          </view>
          <text class="group-sum">
            {{ formatGroupSum(group) }}
          </text>
        </view>

        <view class="acc-list">
          <!--
            右滑账户行 -> 露出「设为默认」。
            已经是默认账户的、以及组合账户（本来就不能当默认）不响应右滑。
          -->
          <wd-swipe-action
            v-for="acc in group.accounts"
            :key="acc.id"
            v-model="swipeStates[acc.id]"
            :disabled="acc.id === defaultAccountId || acc.isCombo"
            class="acc-swipe"
          >
            <view
              class="acc-item"
              @click="onAccountTap(acc)"
            >
            <view class="acc-icon" :style="{ backgroundColor: (acc.color || primaryColor) + '22' }">
              <!--
                账户图标：预设 key（用 AccountIcon 渲染，
                品牌图标是官方填充矢量，通用图标是线性描边）。
                没有图标就退回首字符。
              -->
              <AccountIcon
                v-if="acc.icon"
                :name="acc.icon"
                :size="22"
                :color="acc.color || primaryColor"
              />
              <text
                v-else
                class="acc-icon-text"
                :style="{ color: acc.color || primaryColor }"
              >
                {{ acc.name.slice(0, 1) }}
              </text>
            </view>

            <view class="acc-info">
              <view class="acc-name-row">
                <text class="acc-name">{{ acc.name }}</text>
                <view v-if="acc.id === defaultAccountId" class="default-badge">
                  <text class="default-badge-text">默认</text>
                </view>
              </view>
              <text class="acc-type">{{ acc.isCombo ? '按顺序扣款' : acc.typeName }}</text>
            </view>

            <view class="acc-right">
              <!--
                组合账户不显示余额 —— 它没有钱，显示 0.00 会误导。
                只放一个「组合账户」标签说明它是什么。
              -->
              <text v-if="acc.isCombo" class="acc-combo-tag">组合账户</text>
              <!--
                账户余额：无论正负都不加颜色、不加符号（用户要求）。
                ★ 唯一例外：不计入资产的账户用中性浅灰 ★
                  这类账户不参与总资产，浅灰提示「它不算在这本账里」。
                ★ 这里原来还有一行「额度 xxxx」★
                  信用卡的额度字段已整套删掉，那一行也随之删除；
                  网络借贷沿用信用卡，同样不显示（它只有余额，没有额度）。
              -->
              <MoneyText
                v-else
                :cents="acc.balance_cents"
                :muted="!acc.include_in_total"
                :size="32"
                :weight="500"
              />
            </view>

            <text class="acc-arrow">›</text>
          </view>

            <template #right>
              <view
                class="swipe-default"
                :style="{ backgroundColor: primaryColor }"
                @click.stop="onSetDefaultSwipe(acc)"
              >
                <text class="swipe-action-text">设为默认</text>
              </view>
            </template>
          </wd-swipe-action>
        </view>
      </view>

      <view class="tabbar-space" />
    </scroll-view>

    <!-- 圆角悬浮底栏（与首页同一份组件，图标/主题色自动跟随） -->
    <AppTabBar
      current="account"
      :hold-enabled="settingStore.quickAddHoldAction !== 'none'"
      @single-press="onAddTap"
      @hold-end="onAddHoldEnd"
    />

    <!-- 更新弹窗（全局提示：任何页面都能弹出，读同一份 store 状态） -->
    <!-- 弹窗宿主：外部打开 JSON 时可能在任意一页弹出，
         缺了这一行就退化成原生弹窗，样式与别处不一致 -->
    <AppDialog />
    <UpdateDialog />
  </view>
</template>

<script>
import { ref, reactive, computed, onMounted, onUnmounted } from 'vue'
import { onShow, onHide, onBackPress } from '@dcloudio/uni-app'
import AppHeader from '@/components/AppHeader.vue'
import MoneyText from '@/components/MoneyText.vue'
import EmptyState from '@/components/EmptyState.vue'
import SmoothLineChart from '@/components/SmoothLineChart.vue'
import HeaderAction from '@/components/HeaderAction.vue'
import AccountIcon from '@/components/AccountIcon.vue'
import AppTabBar from '@/components/AppTabBar.vue'
import AppDialog from '@/components/AppDialog.vue'
import UpdateDialog from '@/components/UpdateDialog.vue'
import { useSettingStore } from '@/stores/setting.js'
import { useAccountStore } from '@/stores/account.js'
import { useUiStore } from '@/stores/ui.js'
import { getAssetChangePoints, fillChangePoints } from '@/api/account.js'
import { gotoHomeAndAdd } from '@/utils/tabBar.js'
import { formatCents } from '@/utils/money.js'
import { BASE_SYMBOL } from '@/utils/currency.js'
import { confirmDialog } from '@/utils/dialog.js'
import { handleBackPress } from '@/utils/layerStack.js'
import { bindSwipeAutoClose, closeOpenSwipes } from '@/utils/swipeState.js'

export default {
  components: { AppHeader, MoneyText, EmptyState, SmoothLineChart, HeaderAction, AccountIcon, AppTabBar, AppDialog, UpdateDialog },
  setup() {
    const settingStore = useSettingStore()
    const accountStore = useAccountStore()
    const uiStore = useUiStore()

    const trendRange = ref(1)
    const trendData = ref([])


    const ranges = [
      { months: 1, label: '1月' },
      { months: 3, label: '3月' },
      { months: 6, label: '6月' },
      { months: 12, label: '1年' }
    ]

    const primaryColor = computed(() => settingStore.primaryColor)
    const pageStyle = computed(() => settingStore.cssVars)

    /** 当前默认账户 id */
    const defaultAccountId = computed(() => settingStore.settings.defaultAccountId || '')
    /** 每行右滑展开状态（默认账户 / 组合账户禁用） */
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

    /**
     * 折线图的数据点。
     *
     * ★ 补 0 ★
     *   用户要求「没数据的时刻就记为 0 来画图」——
     *   否则两个变化点之间会直接连成一条直线，
     *   看起来像「这段时间资产没动过」，与事实不符。
     *
     *   实际实现是：没快照的那天沿用上一个已知值（资产确实没变），
     *   只有区间开头还没任何数据时才记 0。
     */
    const trendPoints = computed(() =>
      fillChangePoints(trendData.value, trendRange.value * 31)
    )

    async function loadTrend() {
      try {
        trendData.value = await getAssetChangePoints(trendRange.value)
      } catch (e) {
        // 刷新失败保留上一份，避免切 tab 时趋势图先空一下
        console.warn('[account] 刷新资产趋势失败:', e && e.message)
      }
    }

    function switchRange(months) {
      trendRange.value = months
      loadTrend()
    }

    function formatGroupSum(group) {
      // ★ 组合账户组不显示金额合计 ★
      //   组合没有余额（恒 0），显示「0.00」只会误导。
      //   按用户要求：只保留「组合账户」这个组名，右侧留空。
      if (group.key === 'combo') return ''
      const sum = group.accounts.reduce((acc, a) => acc + a.balance_cents, 0)
      // 本位币符号恒为 ¥（currencySymbol 设置项已删除）
      return formatCents(sum, { symbol: BASE_SYMBOL })
    }

    /** 折线图触摸气泡里的金额（与页面其它地方保持一致） */
    function formatAmount(cents) {
      return formatCents(cents, { symbol: BASE_SYMBOL })
    }

    /**
     * 设为默认账户 —— AI 记账和手动记账都会优先用它
     *
     * 由长按弹出的确认框在用户点「确定」后调用，
     * 弹层的开关由 confirmDialog / AppDialog 自己管，这里只负责写库。
     */
    async function setDefault(acc) {
      // 组合账户不能作为默认账户（它是虚拟账户，不能直接记账）
      if (acc.isCombo) {
        uni.showToast({ title: '组合账户不能设为默认', icon: 'none' })
        return
      }
      if (acc.id === defaultAccountId.value) {
        uni.showToast({ title: '已经是默认账户了', icon: 'none' })
        return
      }
      await settingStore.update({ defaultAccountId: acc.id })
      uni.showToast({ title: `已设为默认：${acc.name}`, icon: 'none' })
    }

    /* ------------------------------------------------------ 记账按钮 */

    /**
     * 短按记账按钮：记下意图并切回首页。
     *
     * ★ 为什么不在本页打开面板 ★
     *   TxnPanel / QuickAddBar 只挂在首页（见 stores/ui.js 的说明），
     *   本页没有这两个组件，就地打开无处安放。
     */
    function onAddTap() {
      gotoHomeAndAdd(settingStore.quickAddTapAction === 'manual' ? 'manual' : 'ai', uiStore)
    }

    /** 长按记账按钮：同样回首页，按长按的配置打开 */
    function onAddHoldEnd() {
      gotoHomeAndAdd(settingStore.quickAddHoldAction === 'manual' ? 'manual' : 'ai', uiStore)
    }

    /* ------------------------------------------------ 右滑设为默认账户 */

    /**
     * 右滑「设为默认」。
     *
     * ★ 先收起右滑，再弹确认框（用户要求）★
     *   点按钮那一刻右滑按钮就收起，不留在页面上等弹窗结束；
     *   确认框问清楚「记账时优先使用这个账户」，确定后才写库。
     */
    async function onSetDefaultSwipe(acc) {
      if (!acc) return
      swipeStates[acc.id] = 'close'
      // 默认账户 / 组合账户本来就被禁用，这里再兜一层
      if (acc.isCombo || acc.id === defaultAccountId.value) return
      const ok = await confirmDialog({
        title: '设为默认账户？',
        content: `记账时会优先使用「${acc.name}」`,
        confirmText: '确定',
        cancelText: '取消'
      })
      if (!ok) return
      await setDefault(acc)
    }

    /** 点整行：进详情页 */
    function onAccountTap(acc) {
      goDetail(acc)
    }

    function goAddAccount() {
      uni.navigateTo({ url: '/pages/account/edit' })
    }

    function goDetail(acc) {
      // ★ 组合账户没有流水、没有详情页 ★
      //   点击直接进编辑页（成员配置、排序都在编辑页里）。
      if (acc.isCombo) {
        uni.navigateTo({ url: `/pages/account/edit?id=${acc.id}` })
        return
      }
      uni.navigateTo({ url: `/pages/account/detail?id=${acc.id}` })
    }

    function goProfile() {
    uni.navigateTo({ url: '/pages/settings/profile' })
  }

    /*
     * ★ 账户页刷新闸门 ★
     *   onMounted 已经查过，首次 onShow 不再重复；
     *   只有流水/账户/周期/导入变化后才重新拉余额和资产趋势。
     */
    let firstShow = true
    let pageVisible = false
    let dirty = false

    async function reloadAccountPage() {
      await accountStore.refresh()
      await loadTrend()
      dirty = false
    }

    onMounted(async () => {
      if (!settingStore.loaded) await settingStore.load()
      await accountStore.load(true)
      await loadTrend()
    })

    onBackPress(() => {
      // 弹层优先：同时存在弹层和右滑时，先收最上层弹层
      if (handleBackPress()) return true
      if (closeOpenSwipes(swipeStates)) return true
      return false
    })

    onUnmounted(() => {
      try {
        uni.$off('txn:changed', markDirty)
        uni.$off('account:changed', markDirty)
        uni.$off('cycle:caughtup', onCycleCaughtUp)
        uni.$off('data:imported', onDataImported)
      } catch (e) {}
    })

    onShow(async () => {
      pageVisible = true
      if (settingStore.loaded) {
        if (firstShow) {
          firstShow = false
        } else if (dirty) {
          await reloadAccountPage()
        }
      }
      settingStore.syncSystemTheme()
      // 重刷原生 tabBar：只有 tab 页才有 tabBar 实例，
      // 主题设置页改完主题后要靠这里把颜色刷回来
      settingStore.refreshTabBar()
    })

    onHide(() => {
      pageVisible = false
    })

    function markDirty() {
      dirty = true
    }

    uni.$on('txn:changed', markDirty)
    uni.$on('account:changed', markDirty)

    /*
     * 周期补记完成后立刻刷新
     *
     * 周期流水会改变账户余额（补记的收支落在实际账户上），
     * 而 App.vue onShow 里的补记是异步写库、本页 refresh 不等它，
     * 余额和资产趋势就会停在补记前的数字。
     * App.vue 补记成功且有新增时 emit 这个事件，这里重新拉一次。
     */
    uni.$on('cycle:caughtup', onCycleCaughtUp)
    function onCycleCaughtUp() {
      dirty = true
      if (!pageVisible || !settingStore.loaded) return
      accountStore.refresh().then(() => loadTrend())
    }

    uni.$on('data:imported', onDataImported)
    function onDataImported() {
      dirty = true
      if (!pageVisible || !settingStore.loaded) return
      accountStore.refresh().then(() => loadTrend())
    }

    return {
      settingStore, accountStore,
      trendRange, ranges, trendData, trendPoints,
      primaryColor, pageStyle, defaultAccountId, swipeStates,
      switchRange, formatGroupSum, formatAmount, setDefault,
      onAccountTap, onSetDefaultSwipe,
      onAddTap, onAddHoldEnd,
      goAddAccount, goDetail, goProfile
    }
  }
}
</script>

<style scoped>
.page-scroll {
  padding: 0 32rpx;
}

/* 顶部环境光已统一由 App.vue 的 .app-page 背景图提供 */

/* 「+ 添加账户」按钮已抽成 components/HeaderAction.vue，四页共用同一套样式 */

/* 总资产卡（总资产金额 + 趋势折线，同一个面板） */
.asset-card {
  position: relative;
  overflow: hidden;
  background:
    radial-gradient(95% 70% at 100% 0%, var(--app-primary-light) 0%, transparent 58%),
    linear-gradient(145deg, var(--app-hero-from) 0%, var(--app-card) 58%, var(--app-card) 100%);
  border: 1rpx solid var(--app-line);
  border-radius: 32rpx;
  /*
   * ★ 上下内边距收紧 ★
   *   原来是 36rpx 32rpx 28rpx，整块面板偏高。
   *   用户要求「矮一些」，所以上 28、下 20 ——
   *   总资产数字本身有行高，不需要再多垫。
   */
  padding: 28rpx 32rpx 20rpx;
  margin-top: 10rpx;
  box-shadow:
    0 26rpx 64rpx -38rpx rgba(15, 23, 42, 0.38),
    0 2rpx 8rpx rgba(15, 23, 42, 0.04),
    inset 0 1rpx 0 var(--app-line);
}

.asset-card::before {
  content: '';
  position: absolute;
  width: 300rpx;
  height: 300rpx;
  top: -160rpx;
  right: -90rpx;
  border-radius: 50%;
  background: radial-gradient(circle, var(--app-primary-light) 0%, transparent 70%);
  pointer-events: none;
}

.asset-overview,
.asset-trend {
  position: relative;
  z-index: 1;
}

/* --------------------------------------------------------- 资产概览 */

/**
 * 概览区：上面净资产大数字，下面一行三格「总资产 / 负债 / 应收」。
 *
 * ★ 上下排而不是左右排 ★
 *   用户要求「总资产和负债排列在净资产下方」。
 *   左右排时净资产被挤在左边一条，金额一长（比如百万级）
 *   右侧几个数字就得换行；上下排之后大数字占满整行宽度，
 *   再长的金额也不会被挤。
 *
 * ★ 大数字不再带「净资产」标签 ★
 *   用户要求删掉。下面的「总资产 / 负债」两格已经把事情说清楚了。
 */
.asset-overview {
  display: flex;
  flex-direction: column;
  gap: 12rpx;
}

/**
 * 下方一行：总资产 | 负债 | 应收（中间竖线分隔，三列等分）
 *
 * ★ 从「标签 + 金额同一行」改成「标签在上、金额在下」★
 *   两格时标签和金额 inline 排得开；变成三格后，每格只有约 185rpx，
 *   标签再和金额挤在一行，金额一到百万级就会把分隔线顶歪、文字被迫换行。
 *   改成上下两行 + 三列等分（flex:1）后，每格宽度固定且相等，
 *   ¥1,234,567.89 这种长金额也放得下，三格永远对齐。
 *   三个标签都是两个字，视觉上也很齐。
 *
 *   ★ 为什么用 flex:1 等分而不是写死宽度 ★
 *     不同机型（尤其是大屏 / 折叠屏）内容宽度不同，
 *     等分会自动适配；写死 rpx 宽度总会有机型对不齐。
 *     间距和分隔线都靠 gap 控制，不额外加 margin。
 */
.asset-sub-row {
  display: flex;
  /* 三格内容结构一致（标签 + 金额两行），按顶部对齐即可 */
  align-items: flex-start;
  gap: 16rpx;
}

.asset-sub-item {
  flex: 1;
  /* min-width:0 允许在极端窄屏下收缩，而不是撑破父级 */
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6rpx;
}

.asset-sub-label {
  font-size: 22rpx;
  color: var(--app-text-3);
}

/**
 * 竖分隔线
 *
 * align-self: center —— 分隔线按整行高度中线对齐，
 * 视觉上落在「标签 + 金额」两行的中间，不会贴着顶。
 */
.asset-sub-divider {
  width: 1rpx;
  height: 24rpx;
  align-self: center;
  background-color: var(--app-line);
}

/* 趋势区：与总资产同面板，用一条渐隐细线隔开 */
.asset-trend {
  position: relative;
  margin-top: 20rpx;
  padding-top: 20rpx;
}

.asset-trend::before {
  content: '';
  position: absolute;
  top: 0;
  left: 4%;
  right: 4%;
  height: 1px;
  background: linear-gradient(90deg, transparent, var(--app-line) 22%, var(--app-line) 78%, transparent);
  pointer-events: none;
}

.trend-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12rpx;
}

/*
 * ★ 折线图与上方内容对齐（不出边）★
 *
 * 「横向太窄」的真正原因不是容器窄，而是 SVG 的缩放模式：
 *   buildSvgSource 以前没写 preserveAspectRatio，默认是 "xMidYMid meet"
 *   —— 等比缩放并居中。viewBox 是 300×100（3:1），
 *   而容器实际是 622×150（4.15:1），比例不同，
 *   meet 按较小的缩放比适配，宽度方向只用了 300×1.5 = 450rpx，
 *   剩下的 172rpx 变成左右各约 86rpx 的空白，
 *   折线看着就像「缩在中间一小条」。
 *
 *   改成 preserveAspectRatio="none" 之后（见 utils/chart.js），
 *   曲线会拉伸铺满整个容器宽度，空白自然消失 ——
 *   所以这里不需要再用负 margin 把图表拉到卡片边缘。
 *   出血到边缘反而会和上面的资产数字、趋势标题行错开，
 *   破坏左对齐。
 *
 * ★ 所以这里只做一件事：不出血，跟上方共用卡片的内边距 ★
 *   宽度就是卡片的 622rpx，左边缘和「总资产」金额、
 *   「趋势图」标题完全对齐。
 *
 * ★ 为什么包一层 view 而不是给组件加 class ★
 *   SmoothLineChart 的根节点在子组件内部，
 *   父组件的 scoped 样式作用到子组件根元素在 App 端不可靠
 *   （编译后可能带不上 data-v 属性）。
 *   包一层本页自己的 view，样式必然生效。
 */
.trend-chart {
  padding: 0;
}

.trend-title {
  font-size: 26rpx;
  font-weight: 600;
  color: var(--app-text-2);
}

.trend-tabs {
  display: flex;
  gap: 8rpx;
}

.trend-tab {
  font-size: 21rpx;
  color: var(--app-text-3);
  padding: 7rpx 16rpx;
  border-radius: 999rpx;
  border: 1rpx solid transparent;
}

.trend-tab.active {
  background-color: var(--app-primary-light);
  border-color: var(--app-primary-light);
  color: var(--app-primary);
  font-weight: 500;
}

/* 分组 */
.group {
  margin-top: 36rpx;
}

.group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14rpx;
  padding: 0 4rpx;
}

.group-title-wrap {
  display: flex;
  align-items: center;
  gap: 12rpx;
  min-width: 0;
}

.section-accent {
  width: 6rpx;
  height: 26rpx;
  border-radius: 999rpx;
  flex-shrink: 0;
  box-shadow: 0 0 12rpx var(--app-primary-light);
}

.group-title {
  font-size: 28rpx;
  color: var(--app-text);
  font-weight: 700;
  letter-spacing: 0.3rpx;
}

.group-sum {
  font-size: 22rpx;
  color: var(--app-text-3);
  flex-shrink: 0;
}

.acc-list {
  background-color: var(--app-card);
  border: 1rpx solid var(--app-line);
  border-radius: 24rpx;
  overflow: hidden;
  box-shadow:
    0 18rpx 44rpx -36rpx rgba(15, 23, 42, 0.35),
    inset 0 1rpx 0 var(--app-line);
}

/*
 * 行分隔线
 *
 * 每行外面现在又包了一层 wd-swipe-action（右滑设为默认），
 * .acc-item 是它唯一子节点，:last-child 会命中每一行 ——
 * 所以要按「wrapper 是否最后一个」重新判定。
 */
.acc-item {
  display: flex;
  align-items: center;
  gap: 20rpx;
  padding: 26rpx 28rpx;
  background-color: var(--app-card);
  border-bottom: 1rpx solid var(--app-line);
}

.acc-item:active {
  background-color: var(--app-card-2);
}

.acc-swipe {
  background-color: var(--app-card);
}

.acc-swipe .acc-item {
  border-bottom: 1rpx solid var(--app-line);
}

.acc-swipe:last-child .acc-item {
  border-bottom: none;
}

.swipe-default {
  width: 170rpx;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.swipe-action-text {
  font-size: 26rpx;
  color: #ffffff;
  font-weight: 500;
}

.acc-icon {
  width: 76rpx;
  height: 76rpx;
  border-radius: 22rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  overflow: hidden;
}

.acc-icon-text {
  font-size: 30rpx;
  font-weight: 600;
}

.acc-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 6rpx;
  min-width: 0;
}

.acc-name-row {
  display: flex;
  align-items: center;
  gap: 10rpx;
}

.acc-name {
  font-size: 28rpx;
  color: var(--app-text);
  font-weight: 500;
}

.acc-type {
  font-size: 22rpx;
  color: var(--app-text-3);
}

.acc-right {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4rpx;
  flex-shrink: 0;
}

/* 组合账户标签（替代余额，说明它是记账用的虚拟账户） */
.acc-combo-tag {
  font-size: 24rpx;
  color: var(--app-primary);
  background-color: var(--app-primary-light);
  padding: 8rpx 18rpx;
  border-radius: 14rpx;
}

.acc-arrow {
  font-size: 32rpx;
  color: var(--app-text-3);
}

/* 默认账户标记 */
.default-badge {
  padding: 0 10rpx;
  height: 30rpx;
  border-radius: 8rpx;
  background-color: var(--app-primary-light);
  display: flex;
  align-items: center;
}

.default-badge-text {
  font-size: 18rpx;
  color: var(--app-primary);
  line-height: 1;
}

.empty-wrap {
  margin-top: 60rpx;
  background-color: var(--app-card);
  border: 1rpx solid var(--app-line);
  border-radius: 24rpx;
  box-shadow: var(--app-shadow);
}

/* ================= 深色模式：与首页同一套「石墨卡片」 ================= */
.wot-theme-dark .asset-card {
  background:
    radial-gradient(95% 70% at 100% 0%, var(--app-primary-light) 0%, transparent 58%),
    linear-gradient(145deg, var(--app-card-2) 0%, var(--app-card) 58%, var(--app-bg) 100%);
  border-color: rgba(255, 255, 255, 0.08);
  box-shadow:
    0 30rpx 70rpx -40rpx rgba(0, 0, 0, 0.9),
    0 2rpx 8rpx rgba(0, 0, 0, 0.35),
    inset 0 1rpx 0 rgba(255, 255, 255, 0.07);
}

.wot-theme-dark .acc-list {
  background-color: var(--app-card);
  border-color: rgba(255, 255, 255, 0.07);
  box-shadow:
    0 18rpx 44rpx -36rpx rgba(0, 0, 0, 0.85),
    inset 0 1rpx 0 rgba(255, 255, 255, 0.05);
}

.wot-theme-dark .acc-item {
  background-color: var(--app-card);
}

.wot-theme-dark .acc-item:active {
  background-color: var(--app-card-2);
}

.wot-theme-dark .empty-wrap {
  background-color: var(--app-card);
  border-color: rgba(255, 255, 255, 0.07);
}

</style>
