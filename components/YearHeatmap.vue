<template>
  <view class="heat-card" :class="{ 'is-embedded': embedded }">
    <!-- 标题 + 年份切换（年份范围由调用方按真实记账数据算好） -->
    <view class="heat-head">
      <text class="heat-title">{{ title }}</text>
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
      GitHub 样式，但拆成上下两块：1~6 月一块、7~12 月一块

      ★ 一列 = 一周（周一在上、周日在下），每格 = 一天，格子是正方形 ★
        半年只有 26 周左右，格子比「整年 53 周挤一行」大得多，
        手机上也能看清、点中。
      ★ 动态范围 ★
        今年 1~6 月只显示 1~6 这块；
        今年 7~12 月把当前半年放上面（7~12 上、1~6 下）；
        往年两块按 1~6 / 7~12 顺序。
        每块内部一律画满整半年，还没到的日期显示为空白格
        （用户要求，不把网格截断在今天）。
    -->
    <view class="heat-body">
      <view v-for="block in blocks" :key="block.key" class="heat-block">
        <!-- 月份标签：与下面的周列同宽同间距 -->
        <view class="heat-months">
          <view v-for="(week, i) in block.weeks" :key="'m' + i" class="month-cell">
            <text v-if="week.label" class="month-text">{{ week.label }}</text>
          </view>
        </view>

        <view class="heat-grid">
          <!-- 左侧星期刻度：周一 / 周三 / 周五 / 周日 -->
          <view class="weekday-col">
            <view v-for="(w, i) in weekdayLabels" :key="i" class="weekday-cell">
              <text class="weekday-text">{{ w }}</text>
            </view>
          </view>

          <view class="heat-weeks">
            <view v-for="(week, wi) in block.weeks" :key="wi" class="week-col">
              <view
                v-for="cell in week.cells"
                :key="cell.key"
                class="heat-cell"
                :class="{ 'is-today': cell.key === todayKey }"
                :style="{
                  backgroundColor: cell.inBlock ? colorOf(cell.level) : 'transparent'
                }"
                @click="onCellTap(cell)"
              />
            </view>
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
import { buildYearHeatBlocks, yearHeatTotal, HEAT_ALPHAS } from '@/utils/heatmap.js'
import { toDayKey } from '@/utils/date.js'

export default {
  name: 'YearHeatmap',
  props: {
    /** 当前显示的年份（数字） */
    year: { type: Number, required: true },
    /** 面板标题：个人信息页「年度热力图」/ 统计页「热力图」 */
    title: { type: String, default: '年度热力图' },
    /** 该年按日汇总：{ 'YYYY-MM-DD': { expense, income, count } } */
    dayData: { type: Object, default: () => ({}) },
    /** 可切换的最早年份（最早一笔流水的年份） */
    minYear: { type: Number, default: 2020 },
    /** 可切换的最晚年份（今年） */
    maxYear: { type: Number, default: 2026 },
    /**
     * 嵌入模式：放进统计页那种已有卡片里时用。
     * 去掉自己的卡片底色 / 内边距 / 外边距；
     * 标题和年份切换仍保留在面板顶部（年份切换在右上角）。
     */
    embedded: { type: Boolean, default: false }
  },
  emits: ['year-change'],
  setup(props, { emit }) {
    const settingStore = useSettingStore()
    const todayKey = toDayKey()

    /* 周一在上、周日在下；中间留空避免七个标签挤成一团 */
    const weekdayLabels = ['一', '', '三', '', '五', '', '日']

    const blocks = computed(() => buildYearHeatBlocks(props.year, props.dayData, new Date()))
    const totalLabel = computed(() =>
      formatCents(yearHeatTotal(props.dayData), { symbol: '¥' })
    )

    /**
     * 档位配色
     *
     * ★ 用主题色 + 透明度，而不是写死绿色 ★
     *   全 App 的主色由用户选，热力图必须跟着换色；
     *   0 档用卡片浅底（--app-card-2），深浅色模式都能看出「这天没支出」。
     */
    function colorOf(level) {
      if (!level) return 'var(--app-card-2)'
      return tintOf(settingStore.primaryColor, HEAT_ALPHAS[level] || HEAT_ALPHAS[1])
    }

    function prevYear() {
      if (props.year <= props.minYear) return
      emit('year-change', props.year - 1)
    }

    function nextYear() {
      if (props.year >= props.maxYear) return
      emit('year-change', props.year + 1)
    }

    /** 点格子看当天；补位格（半年之外的日期）不响应 */
    function onCellTap(cell) {
      if (!cell.inBlock) return
      if (!cell.count && !cell.expense) return
      const amount = formatCents(cell.expense, { symbol: '¥' })
      uni.showToast({ title: `${cell.key} 支出 ${amount}`, icon: 'none' })
    }

    return {
      todayKey, weekdayLabels, blocks, totalLabel,
      colorOf, prevYear, nextYear, onCellTap
    }
  }
}
</script>

<style scoped>
.heat-card {
  background-color: var(--app-card);
  border-radius: 24rpx;
  padding: 24rpx;
  margin-top: 24rpx;
  box-sizing: border-box;
}

/*
 * 嵌入统计页卡片：外层已有背景 / 内边距 / 描边，
 * 这里连全局卡片材质一起让出去，否则会多出一圈边框和阴影。
 */
.heat-card.is-embedded {
  background-color: transparent;
  border: none;
  border-radius: 0;
  padding: 0;
  margin-top: 0;
  box-shadow: none;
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

/* 两块之间留一点距离，不写「1-6月」这种标题（用户要求） */
.heat-block + .heat-block {
  margin-top: 18rpx;
}

/*
 * 月份标签行
 * margin-left = 星期列宽度 + 间距，保证「1月」正好落在第一列上方。
 */
.heat-months {
  display: flex;
  gap: 2rpx;
  height: 20rpx;
  margin-left: 28rpx;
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

.heat-grid {
  display: flex;
  align-items: stretch;
  gap: 6rpx;
}

/* 星期列：7 个等高槽位，跟随右侧网格总高度拉伸 */
.weekday-col {
  width: 22rpx;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
}

.weekday-cell {
  flex: 1;
  display: flex;
  align-items: center;
}

.weekday-text {
  font-size: 14rpx;
  line-height: 1;
  color: var(--app-text-3);
}

.heat-weeks {
  flex: 1;
  min-width: 0;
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
 * ★ 每个格子是正方形 ★
 *   宽度由周列均分（半年约 26 列，约 20rpx），
 *   高度用 aspect-ratio 跟随宽度，不再写成固定 12rpx。
 */
.heat-cell {
  width: 100%;
  aspect-ratio: 1;
  border-radius: 3rpx;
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
  border-radius: 4rpx;
}

.heat-total {
  font-size: 20rpx;
  color: var(--app-text-2);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
</style>
