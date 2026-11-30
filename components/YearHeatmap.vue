<template>
  <view class="heat-card">
    <!-- 标题 + 年份切换（年份范围由调用方按真实记账数据算好） -->
    <view class="heat-head">
      <text class="heat-title">年度热力图</text>
      <view class="year-switch">
        <text
          class="year-arrow"
          :class="{ 'is-disabled': year <= minYear }"
          @click="prevYear"
        >‹</text>
        <text class="year-text">{{ year }}</text>
        <text
          class="year-arrow"
          :class="{ 'is-disabled': year >= maxYear }"
          @click="nextYear"
        >›</text>
      </view>
    </view>

    <!--
      GitHub 贡献图样式：一列 = 一周（周一在上、周日在下）

      ★ 为什么改成周列 ★
        按月分行时每个月一行，看不出「连续几周都花得多」；
        周列把同一天在一年里的位置固定住，颜色能连成块，
        和 GitHub 的年度贡献图是同一个读法。

      ★ 动态范围 ★
        今年只画到今天（最后一列里今天之后透明）；
        往年画满 12 月，跨到下一年的格子也透明；
        年份范围由个人信息页按真实流水算好传进来。
    -->
    <view class="heat-body">
      <view class="weekday-col">
        <text
          v-for="(w, i) in weekdayLabels"
          :key="i"
          class="weekday-text"
        >{{ w }}</text>
      </view>

      <view class="heat-main">
        <!-- 月份标签：挂在包含每月 1 号的那一列上 -->
        <view class="heat-months">
          <view v-for="(week, i) in weeks" :key="'m' + i" class="month-cell">
            <text v-if="week.label" class="month-text">{{ week.label }}</text>
          </view>
        </view>

        <view class="heat-weeks">
          <view v-for="(week, wi) in weeks" :key="wi" class="week-col">
            <view
              v-for="cell in week.cells"
              :key="cell.key"
              class="heat-cell"
              :class="{ 'is-today': cell.key === todayKey }"
              :style="{
                backgroundColor: cell.inYear && !cell.future ? colorOf(cell.level) : 'transparent'
              }"
              @click="onCellTap(cell)"
            />
          </view>
        </view>
      </view>
    </view>

    <!-- 图例 + 全年支出合计 -->
    <view class="heat-foot">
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
      <text class="heat-total">全年支出 {{ totalLabel }}</text>
    </view>
  </view>
</template>

<script>
import { computed } from 'vue'
import { useSettingStore } from '@/stores/setting.js'
import { tintOf } from '@/utils/theme.js'
import { formatCents } from '@/utils/money.js'
import { buildYearHeatWeeks, yearHeatTotal } from '@/utils/heatmap.js'
import { toDayKey } from '@/utils/date.js'

export default {
  name: 'YearHeatmap',
  props: {
    /** 当前显示的年份（数字） */
    year: { type: Number, required: true },
    /** 该年按日汇总：{ 'YYYY-MM-DD': { expense, income, count } } */
    dayData: { type: Object, default: () => ({}) },
    /** 可切换的最早年份（最早一笔流水的年份） */
    minYear: { type: Number, default: 2020 },
    /** 可切换的最晚年份（今年） */
    maxYear: { type: Number, default: 2026 }
  },
  emits: ['year-change'],
  setup(props, { emit }) {
    const settingStore = useSettingStore()
    const todayKey = toDayKey()

    /*
     * 周一在上、周日在下。
     * 只标一 / 三 / 五 / 日 四个刻度，中间留空 —— 七个标签全写会挤成一团。
     */
    const weekdayLabels = ['一', '', '三', '', '五', '', '日']

    const weeks = computed(() => buildYearHeatWeeks(props.year, props.dayData, new Date()))
    const totalLabel = computed(() =>
      formatCents(yearHeatTotal(props.dayData), { symbol: '¥' })
    )

    /**
     * 档位配色
     *
     * ★ 用主题色 + 透明度，而不是写死绿色 ★
     *   全 App 的主色由用户选，热力图必须跟着换色；
     *   0 档用卡片浅底（--app-card-2），深浅色模式都能看出「这里没数据」。
     */
    function colorOf(level) {
      if (!level) return 'var(--app-card-2)'
      const alpha = [0, 0.16, 0.30, 0.46, 0.68][level] || 0.16
      return tintOf(settingStore.primaryColor, alpha)
    }

    function prevYear() {
      if (props.year <= props.minYear) return
      emit('year-change', props.year - 1)
    }

    function nextYear() {
      if (props.year >= props.maxYear) return
      emit('year-change', props.year + 1)
    }

    /**
     * 点格子看当天
     * 热力图只表达深浅，具体金额还是得点一下；
     * 没有记录的日子（含去年补齐 / 今年未来）不弹。
     */
    function onCellTap(cell) {
      if (!cell.inYear || cell.future) return
      if (!cell.count && !cell.expense) return
      const amount = formatCents(cell.expense, { symbol: '¥' })
      uni.showToast({ title: `${cell.key} 支出 ${amount}`, icon: 'none' })
    }

    return {
      todayKey, weekdayLabels, weeks, totalLabel,
      colorOf, prevYear, nextYear, onCellTap
    }
  }
}
</script>

<style scoped>
.heat-card {
  background-color: var(--app-card);
  border-radius: 20rpx;
  padding: 24rpx;
  margin-top: 24rpx;
}

.heat-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 20rpx;
}

.heat-title {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--app-text);
}

.year-switch {
  display: flex;
  align-items: center;
  gap: 12rpx;
}

.year-arrow {
  width: 44rpx;
  height: 44rpx;
  line-height: 40rpx;
  text-align: center;
  font-size: 36rpx;
  color: var(--app-text-2);
  background-color: var(--app-card-2);
  border-radius: 50%;
}

.year-arrow.is-disabled {
  opacity: 0.3;
}

.year-text {
  font-size: 26rpx;
  color: var(--app-text);
  font-variant-numeric: tabular-nums;
  min-width: 76rpx;
  text-align: center;
}

.heat-body {
  display: flex;
  align-items: flex-start;
}

/*
 * 左侧星期刻度
 * padding-top 与上面的月份标签行等高，保证「一」对齐第一行格子。
 */
.weekday-col {
  width: 30rpx;
  flex-shrink: 0;
  padding-top: 20rpx;
  display: flex;
  flex-direction: column;
}

.weekday-text {
  height: 12rpx;
  line-height: 12rpx;
  margin-bottom: 2rpx;
  font-size: 14rpx;
  color: var(--app-text-3);
}

.heat-main {
  flex: 1;
  min-width: 0;
}

/* 月份标签行：与周列同宽同间距，标签绝对定位向右溢出 */
.heat-months {
  display: flex;
  gap: 2rpx;
  height: 20rpx;
}

.month-cell {
  flex: 1;
  min-width: 0;
  position: relative;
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

.heat-weeks {
  display: flex;
  gap: 2rpx;
}

.week-col {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2rpx;
}

/*
 * 格子：宽度由周列均分（约 11rpx），高度 16rpx。
 * 53 列要在手机宽度里放下，只能做到这个尺寸；
 * GitHub 手机端也是同样的密度。
 */
.heat-cell {
  width: 100%;
  height: 12rpx;
  border-radius: 2rpx;
}

/* 今天描一圈正文色，和月历的「今天」呼应 */
.heat-cell.is-today {
  box-shadow: inset 0 0 0 1px var(--app-text);
}

.heat-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 16rpx;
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
  border-radius: 3rpx;
}

.heat-total {
  font-size: 20rpx;
  color: var(--app-text-2);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
</style>
