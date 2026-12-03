<template>
  <wd-popup
    v-model="visible"
    position="bottom"
    :safe-area-inset-bottom="true"
    :lock-scroll="true"
    :z-index="130"
    custom-style="background-color: var(--app-card); border-radius: 28rpx 28rpx 0 0; max-height: 88vh;"
  >
    <view class="rs">
      <view class="rs-head">
        <text class="rs-cancel" @click="close">取消</text>
        <text class="rs-title">设置周期</text>
        <text class="rs-confirm" @click="confirm">确定</text>
      </view>

      <scroll-view class="rs-body" scroll-y>
        <text class="rs-label">重复</text>
        <view class="rs-types">
          <view
            v-for="r in recurrences"
            :key="r.key"
            class="rs-type"
            :class="{ on: draft.recurrence === r.key }"
            @click="pickRecurrence(r.key)"
          >{{ r.name }}</view>
        </view>

        <template v-if="isWeekday">
          <text class="rs-label">星期</text>
          <view class="rs-weekdays">
            <view
              v-for="(name, i) in weekdayNames"
              :key="name"
              class="rs-weekday"
              :class="{ on: draft.weekday === i + 1 }"
              @click="draft.weekday = i + 1"
            >{{ name }}</view>
          </view>
        </template>

        <template v-else-if="draft.recurrence === 'monthly'">
          <text class="rs-label">每月几号</text>
          <view class="rs-days">
            <view
              v-for="d in 31"
              :key="d"
              class="rs-day"
              :class="{ on: draft.day_of_month === d }"
              @click="draft.day_of_month = d"
            >{{ d }}</view>
          </view>
        </template>

        <template v-else-if="draft.recurrence === 'yearly'">
          <text class="rs-label">月份</text>
          <view class="rs-months">
            <view
              v-for="m in 12"
              :key="m"
              class="rs-month"
              :class="{ on: draft.month_of_year === m }"
              @click="setMonth(m)"
            >{{ m }}月</view>
          </view>
          <text class="rs-label">日期</text>
          <view class="rs-days">
            <view
              v-for="d in daysOfMonth"
              :key="d"
              class="rs-day"
              :class="{ on: draft.day_of_month === d }"
              @click="draft.day_of_month = d"
            >{{ d }}</view>
          </view>
        </template>

        <template v-else-if="draft.recurrence === 'interval'">
          <text class="rs-label">间隔天数</text>
          <view class="rs-interval">
            <input
              v-model="draft.interval_days"
              class="rs-input"
              type="number"
              confirm-type="done"
            />
            <text class="rs-unit">天</text>
          </view>
          <view class="rs-quick">
            <view
              v-for="n in [1, 7, 14, 30, 90]"
              :key="n"
              class="rs-quick-item"
              :class="{ on: Number(draft.interval_days) === n }"
              @click="draft.interval_days = n"
            >每 {{ n }} 天</view>
          </view>
        </template>
      </scroll-view>
    </view>
  </wd-popup>
</template>

<script>
import { computed, reactive, watch, onUnmounted } from 'vue'
import { pushLayer } from '@/utils/layerStack.js'

const RECURRENCES = [
  { key: 'daily', name: '每天' },
  { key: 'weekly', name: '每周' },
  { key: 'biweekly', name: '每两周' },
  { key: 'monthly', name: '每月' },
  { key: 'yearly', name: '每年' },
  { key: 'interval', name: '每间隔天' }
]

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

export default {
  name: 'CycleRuleSheet',
  props: {
    modelValue: { type: Boolean, default: false },
    recurrence: { type: String, default: 'monthly' },
    weekday: { type: Number, default: 1 },
    dayOfMonth: { type: Number, default: 1 },
    monthOfYear: { type: Number, default: 1 },
    intervalDays: { type: Number, default: 7 }
  },
  emits: ['update:modelValue', 'rule-confirm'],
  setup(props, { emit }) {
    const visible = computed({
      get: () => props.modelValue,
      set: (v) => emit('update:modelValue', v)
    })

    const draft = reactive({
      recurrence: props.recurrence,
      weekday: props.weekday,
      day_of_month: props.dayOfMonth,
      month_of_year: props.monthOfYear,
      interval_days: props.intervalDays
    })

    watch(
      () => props.modelValue,
      (open) => {
        if (!open) return
        draft.recurrence = props.recurrence
        draft.weekday = props.weekday
        draft.day_of_month = props.dayOfMonth
        draft.month_of_year = props.monthOfYear
        draft.interval_days = props.intervalDays
      }
    )

    /*
     * ★ 接入弹层栈 ★
     *   这个弹层叠在周期面板之上，侧滑返回 / 返回键应该先收起它，
     *   而不是连同周期面板一起关掉。
     *   打开时登记、关闭 / 卸载时摘掉，和 CategoryPickerSheet 同一套做法。
     */
    let unregisterLayer = null

    watch(
      () => props.modelValue,
      (open) => {
        if (open) {
          if (!unregisterLayer) {
            unregisterLayer = pushLayer(() => { visible.value = false }, 'cycleRuleSheet')
          }
          return
        }
        if (unregisterLayer) {
          unregisterLayer()
          unregisterLayer = null
        }
      }
    )

    onUnmounted(() => {
      if (unregisterLayer) {
        unregisterLayer()
        unregisterLayer = null
      }
    })

    const isWeekday = computed(() => ['weekly', 'biweekly'].includes(draft.recurrence))
    const daysOfMonth = computed(() => {
      const month = Math.max(1, Math.min(12, Number(draft.month_of_year) || 1))
      // 2 月按 29 天兜底，避免显示出不存在的 2/30、2/31
      const max = new Date(2024, month, 0).getDate()
      return max
    })

    function pickRecurrence(key) {
      draft.recurrence = key
      if (key === 'monthly' || key === 'yearly') {
        const max = key === 'yearly' ? daysOfMonth.value : 31
        draft.day_of_month = Math.max(1, Math.min(max, Number(draft.day_of_month) || 1))
      }
    }

    function setMonth(m) {
      draft.month_of_year = m
      const max = new Date(2024, m, 0).getDate()
      if (Number(draft.day_of_month) > max) draft.day_of_month = max
    }

    function close() {
      visible.value = false
    }

    function confirm() {
      const rec = RECURRENCES.some((r) => r.key === draft.recurrence)
        ? draft.recurrence
        : 'monthly'
      emit('rule-confirm', {
        recurrence: rec,
        weekday: Math.max(1, Math.min(7, Number(draft.weekday) || 1)),
        day_of_month: Math.max(1, Math.min(31, Number(draft.day_of_month) || 1)),
        month_of_year: Math.max(1, Math.min(12, Number(draft.month_of_year) || 1)),
        interval_days: Math.max(1, Math.min(365, Number(draft.interval_days) || 1))
      })
      visible.value = false
    }

    return {
      visible, draft, recurrences: RECURRENCES, weekdayNames: WEEKDAYS,
      isWeekday, daysOfMonth,
      pickRecurrence, setMonth, close, confirm
    }
  }
}
</script>

<style scoped>
.rs {
  padding-bottom: env(safe-area-inset-bottom);
}

.rs-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 26rpx 32rpx 18rpx;
}

.rs-cancel,
.rs-confirm {
  font-size: 26rpx;
  line-height: 1.4;
}

.rs-cancel {
  color: var(--app-text-3);
}

.rs-confirm {
  color: var(--app-primary);
  font-weight: 600;
}

.rs-title {
  font-size: 30rpx;
  font-weight: 700;
  color: var(--app-text);
}

.rs-body {
  max-height: 68vh;
  padding: 0 32rpx 24rpx;
  box-sizing: border-box;
}

.rs-label {
  display: block;
  margin: 20rpx 4rpx 12rpx;
  font-size: 22rpx;
  font-weight: 500;
  letter-spacing: 1rpx;
  color: var(--app-text-3);
}

.rs-types {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12rpx;
}

.rs-type {
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1rpx solid var(--app-line);
  border-radius: 16rpx;
  font-size: 24rpx;
  color: var(--app-text-2);
}

.rs-type.on {
  border-color: var(--app-primary);
  background-color: var(--app-primary-light-solid);
  color: var(--app-primary);
  font-weight: 600;
}

.rs-weekdays,
.rs-months,
.rs-days {
  display: grid;
  gap: 8rpx;
}

.rs-weekdays {
  grid-template-columns: repeat(7, 1fr);
}

.rs-months {
  grid-template-columns: repeat(6, 1fr);
}

.rs-days {
  grid-template-columns: repeat(7, 1fr);
}

.rs-weekday,
.rs-month,
.rs-day {
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 14rpx;
  border: 1rpx solid var(--app-line);
  font-size: 22rpx;
  color: var(--app-text-2);
  font-variant-numeric: tabular-nums;
}

.rs-day {
  height: 56rpx;
}

.rs-weekday.on,
.rs-month.on,
.rs-day.on {
  border-color: var(--app-primary);
  background-color: var(--app-primary-light-solid);
  color: var(--app-primary);
  font-weight: 600;
}

.rs-interval {
  display: flex;
  align-items: center;
  gap: 12rpx;
}

.rs-input {
  width: 180rpx;
  height: 68rpx;
  padding: 0 20rpx;
  border: 1rpx solid var(--app-line);
  border-radius: 14rpx;
  background-color: var(--app-card-2);
  color: var(--app-text);
  font-size: 28rpx;
  text-align: center;
}

.rs-unit {
  font-size: 24rpx;
  color: var(--app-text-3);
}

.rs-quick {
  display: flex;
  flex-wrap: wrap;
  gap: 10rpx;
  margin-top: 16rpx;
}

.rs-quick-item {
  padding: 12rpx 20rpx;
  border: 1rpx solid var(--app-line);
  border-radius: 999rpx;
  font-size: 22rpx;
  color: var(--app-text-2);
}

.rs-quick-item.on {
  border-color: var(--app-primary);
  background-color: var(--app-primary-light-solid);
  color: var(--app-primary);
}
</style>
