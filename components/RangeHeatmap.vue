<template>
  <view v-if="weeks.length" class="rh-root">
    <!--
      横向滚动的 GitHub 网格
      ★ 只画所选区间 ★
        每列 = 一周（周一~周日），每格 = 一天；
        区间外的补位格透明，不会混进别的日期。
      ★ 区间很长时 ★
        格子有最小尺寸（12rpx），放不下就横向滚动，
        不会把一整年的格子压成一条细线。
    -->
    <scroll-view class="rh-scroll" scroll-x :style="{ height: scrollHeight + 'rpx' }">
      <view class="rh-inner" :style="{ width: innerWidth + 'rpx' }">
        <view class="rh-months">
          <view
            v-for="(week, i) in weeks"
            :key="'m' + i"
            class="month-cell"
            :style="{ width: cell + 'rpx' }"
          >
            <text v-if="week.label" class="month-text">{{ week.label }}</text>
          </view>
        </view>

        <view class="rh-grid">
          <view class="weekday-col">
            <text
              v-for="(w, i) in weekdayLabels"
              :key="i"
              class="weekday-text"
              :style="{ height: cell + 'rpx', lineHeight: cell + 'rpx' }"
            >{{ w }}</text>
          </view>

          <view class="heat-weeks">
            <view v-for="(week, wi) in weeks" :key="wi" class="week-col">
              <view
                v-for="c in week.cells"
                :key="c.key"
                class="heat-cell"
                :class="{ 'is-today': c.key === todayKey }"
                :style="{
                  width: cell + 'rpx',
                  height: cell + 'rpx',
                  backgroundColor: c.inRange ? colorOf(c.level) : 'transparent'
                }"
                @click="onCellTap(c)"
              />
            </view>
          </view>
        </view>
      </view>
    </scroll-view>

    <view class="rh-foot">
      <view class="legend">
        <text class="legend-text">支出少</text>
        <view
          v-for="lv in 4"
          :key="lv"
          class="legend-cell"
          :style="{ backgroundColor: colorOf(lv) }"
        />
        <text class="legend-text">多</text>
      </view>
      <text class="rh-days">{{ dayCount }} 天</text>
    </view>
  </view>
</template>

<script>
import { computed } from 'vue'
import { useSettingStore } from '@/stores/setting.js'
import { tintOf } from '@/utils/theme.js'
import { formatCents } from '@/utils/money.js'
import { buildRangeHeatWeeks } from '@/utils/heatmap.js'
import { toDayKey } from '@/utils/date.js'

/**
 * 统计页「热力图」面板：只画所选区间
 *
 * ★ 和首页月历 / 个人信息页年度热力图的区别 ★
 *   月历是一个自然月；年度热力图固定一整年；这里跟着统计页的
 *   时间筛选走 —— 近一月就画 30 天，某个月就画那个月。
 *   天数少于 minDays（默认 30）时整块不画（由页面 v-if 控制）。
 */
export default {
  name: 'RangeHeatmap',
  props: {
    /** 区间起始日 YYYY-MM-DD */
    startDay: { type: String, default: '' },
    /** 区间结束日 YYYY-MM-DD */
    endDay: { type: String, default: '' },
    /** 按日汇总：{ 'YYYY-MM-DD': { expense, income, count } } */
    dayData: { type: Object, default: () => ({}) },
    /** 少于多少天不画（默认 30） */
    minDays: { type: Number, default: 30 }
  },
  setup(props) {
    const settingStore = useSettingStore()
    const todayKey = toDayKey()

    const weekdayLabels = ['一', '', '三', '', '五', '', '日']

    const rangeData = computed(() =>
      buildRangeHeatWeeks(props.startDay, props.endDay, props.dayData, props.minDays)
    )
    const dayCount = computed(() => rangeData.value.days)
    const weeks = computed(() => rangeData.value.weeks)

    /**
     * 格子边长（rpx）。
     *
     * 卡片内容区约 630rpx，减去星期列和间隙约 594rpx 可用。
     * 区间短（几周）时用大格子（上限 56rpx）；区间长就缩小，
     * 最小 12rpx，再放不下由 scroll-view 横向滚动。
     */
    const cell = computed(() => {
      const n = weeks.value.length
      if (!n) return 0
      const fit = Math.floor((594 - (n - 1) * 2) / n)
      return Math.max(12, Math.min(56, fit))
    })

    /** 滚动内容总宽：星期列 30 + 间距 6 + 各周格子 */
    const innerWidth = computed(() => {
      const n = weeks.value.length
      if (!n) return 0
      return 36 + n * cell.value + (n - 1) * 2
    })

    /** scroll-view 高度：月份行 20 + 7 行格子 + 行间距 */
    const scrollHeight = computed(() => 20 + 7 * cell.value + 6 * 2 + 4)

    function colorOf(level) {
      if (!level) return 'var(--app-card-2)'
      const alpha = [0, 0.16, 0.30, 0.46, 0.68][level] || 0.16
      return tintOf(settingStore.primaryColor, alpha)
    }

    function onCellTap(c) {
      if (!c.inRange) return
      if (!c.expense && !c.count) return
      const amount = formatCents(c.expense, { symbol: '¥' })
      uni.showToast({ title: `${c.key} 支出 ${amount}`, icon: 'none' })
    }

    return {
      todayKey, weekdayLabels, dayCount, weeks, cell, innerWidth, scrollHeight,
      colorOf, onCellTap
    }
  }
}
</script>

<style scoped>
.rh-root {
  margin-top: 8rpx;
}

.rh-scroll {
  width: 100%;
  white-space: nowrap;
}

.rh-inner {
  display: flex;
  flex-direction: column;
}

.rh-months {
  display: flex;
  gap: 2rpx;
  height: 20rpx;
  margin-left: 36rpx;
}

.month-cell {
  position: relative;
  flex-shrink: 0;
}

.month-text {
  position: absolute;
  left: 0;
  top: 0;
  font-size: 14rpx;
  line-height: 20rpx;
  color: var(--app-text-3);
  white-space: nowrap;
}

.rh-grid {
  display: flex;
  align-items: flex-start;
  gap: 6rpx;
}

.weekday-col {
  width: 30rpx;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
}

.weekday-text {
  font-size: 14rpx;
  color: var(--app-text-3);
  /* 和右侧周列的 2rpx 行间距对齐，避免越往下偏差越大 */
  margin-bottom: 2rpx;
}

.weekday-text:last-child {
  margin-bottom: 0;
}

.heat-weeks {
  display: flex;
  gap: 2rpx;
}

.week-col {
  display: flex;
  flex-direction: column;
  gap: 2rpx;
  flex-shrink: 0;
}

.heat-cell {
  border-radius: 3rpx;
}

.heat-cell.is-today {
  box-shadow: inset 0 0 0 1px var(--app-text);
}

.rh-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 14rpx;
  gap: 16rpx;
}

.legend {
  display: flex;
  align-items: center;
  gap: 6rpx;
}

.legend-text {
  font-size: 18rpx;
  color: var(--app-text-3);
}

.legend-cell {
  width: 18rpx;
  height: 18rpx;
  border-radius: 4rpx;
}

.rh-days {
  font-size: 20rpx;
  color: var(--app-text-2);
  flex-shrink: 0;
}
</style>
