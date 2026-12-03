<template>
  <view class="dfb">
    <!--
      ★ 时间筛选方式切换（用户指定）★
        文案固定为「年月日筛选 / 自定义筛选」。
        .mode-toggle/.mode-tag 这两个类名被 scripts/test-date-mode-toggle.mjs
        逐字断言，不能改名；样式本体统一放在 App.vue 的全局 <style> 里
        （和统计页、分类管理页的分段切换是同一套，见下方 style 注释）。
    -->
    <view class="mode-toggle">
      <text
        class="mode-tag"
        :class="{ active: mode === 'period' }"
        @click="pickMode('period')"
      >年月日筛选</text>
      <text
        class="mode-tag"
        :class="{ active: mode === 'custom' }"
        @click="pickMode('custom')"
      >自定义筛选</text>
    </view>

    <!-- 年月日筛选：沿用原来的三级联动，一行没改 -->
    <DateRangePicker
      v-if="mode === 'period'"
      ref="periodRef"
      :model-value="modelValue"
      @range-change="onPeriodChange"
    />

    <!--
      自定义筛选

      ★ 一行：预设下拉 + 开始日期 + 结束日期 ★
        用户原话「只显示开始日期和结束日期，其他不要，显示在一行」，
        后来又要求「在最左侧再增加一个下拉框，支持选择自定义 / 近一周 /
        近一月 / 近半年 / 近一年 / 近五年」。所以这一行现在是三格。

      ★ 预设与手动选择怎么保持一致 ★
        预设不单独存状态，而是**反推**出来的：
        当前起止日正好等于某个预设的区间，左边就显示那个预设；
        否则显示「自定义」。这样「手动改日期 → 左边自动变自定义」
        是自然结果，不需要在两个地方同步一个 activePreset 变量
        （那种写法一定会漏：改一处忘一处）。

      ★ 为什么点开的是 wd-calendar 而不是原生 picker ★
        用户要求「日期选择面板使用和记账面板日期选择一致」——
        记账面板（components/TxnPanel.vue）用的是 wd-calendar，
        同一个组件，翻月、今天高亮、选中态才会长得一模一样。
    -->
    <view v-else class="custom-row">
      <!-- 预设：和年月日一样的下拉菜单，不再用原生 picker 的底部弹层 -->
      <view
        class="custom-preset"
        :class="{ 'is-open': presetOpen }"
        @click="togglePreset"
      >
        <view class="preset-inner">
          <text class="preset-text">{{ activePresetLabel }}</text>
          <DropdownArrow :active="presetOpen" />
        </view>
      </view>

      <!--
        ★ 一个格显示整段区间（用户本轮第 5 条）★
          原话：「我希望像订酒店那样，他是选择一个区间的起末」。
          两个独立的「开始日期 / 结束日期」框会让人以为要分两次选；
          合成一个「A → B」的区间显示，点开一个面板选完两端，
          才是订酒店那种交互。
      -->
      <view class="custom-cell custom-range" @click="openCalendar()">
        <text class="custom-value" :class="{ placeholder: !startDay || !endDay }">
          {{ rangeText }}
        </text>
      </view>

      <!-- 预设下拉：遮罩 + 面板，样式与年月日的 .drp-mask / .drp-panel 一致 -->
      <view
        v-if="presetOpen"
        class="preset-mask"
        @click="closePreset"
        @touchmove.stop
      />
      <view v-if="presetOpen" class="preset-panel">
        <scroll-view class="preset-panel-scroll" scroll-y>
          <view
            v-for="p in PRESETS"
            :key="p.key"
            class="preset-opt"
            :class="{ 'is-active': p.key === activePresetKey }"
            @click="pickPreset(p)"
          >
            <text class="preset-opt-label">{{ p.label }}</text>
            <text v-if="p.key === activePresetKey" class="preset-opt-check">✓</text>
          </view>
        </scroll-view>
      </view>
    </view>

    <!--
      ★ 一个区间日历，一次选完起止（用户本轮第 5 条）★

      ★ 用户原话 ★
        「现在选择自定义的时候，它是手动选择了两个日期；
        我希望像订酒店那样，他是选择一个区间的起末」。

      ★ 为什么之前是两个日历 ★
        上一版是「点开始日期 → 选一天 → 点结束日期 → 再选一天」，
        两次弹层、两次确认，且中间看不到已选的区间宽度。
        现在用 wd-calendar 的 type="daterange"：
          一个面板里先点起点、再点讫点，
          中间的日子有连续选中态，与订酒店选日期完全一致。

      ★ confirm 回传的是数组 ★
        单日历的 value 是 number，区间日历的 value 是 [startTs, endTs]。
        两个都转成 YYYY-MM-DD 后交给 commit()（它负责交换颠倒）。
    -->
    <wd-calendar
      ref="rangeCalRef"
      v-model="rangeValue"
      type="daterange"
      :min-date="minDate"
      :max-date="maxDate"
      :with-cell="false"
      :z-index="CALENDAR_Z_INDEX"
      title="选择日期区间"
      confirm-text="确定"
      @open="onCalendarOpen"
      @cancel="onCalendarCancel"
      @confirm="onRangeConfirm"
    />
  </view>
</template>

<script>
import { ref, computed, nextTick, watch, onUnmounted } from 'vue'
import DateRangePicker from '@/components/DateRangePicker.vue'
import DropdownArrow from '@/components/DropdownArrow.vue'
import { toDayKey, parseDayKey, shiftDay } from '@/utils/date.js'
import { pushLayer } from '@/utils/layerStack.js'

/**
 * 时间筛选条（全部交易页 / 统计页共用）
 *
 * ★ 为什么要抽成组件 ★
 *   两个页面原本各自写了一份完全一样的 toggle + 自定义区间代码，
 *   改文案、改日期面板就得改两遍，而且必然会改漏一处 ——
 *   之前那版就是因为一边用原生 picker 一边想用 wd-calendar，观感对不上。
 *   抽出来之后两页共用同一份实现，想不一致都难。
 *
 * ★ 状态仍然由页面持有 ★
 *   组件只负责「显示 + 把用户的选择抛出去」，不放自己的业务状态。
 *   来回切 tab 时状态不会丢，也不担心组件卸载后丢值。
 */

/**
 * 预设区间（用户指定的六项，顺序也照他说的）
 *
 * 除以「自定义」以外的跨度都是**含今天、往前数**：
 *   近一周 = 今天 + 前 6 天（共 7 天），而不是「上周一到现在」——
 *   后者会算出 8~14 天，用户会觉得自己选错了。
 */
const PRESETS = [
  { key: 'custom', label: '自定义' },
  { key: 'week', label: '近一周' },
  { key: 'month', label: '近一月' },
  { key: 'halfYear', label: '近半年' },
  { key: 'year', label: '近一年' },
  { key: 'fiveYear', label: '近五年' }
]

/**
 * 日历弹层的层级
 *
 * ★ 为什么必须显式抬到 1100 ★
 *   wd-calendar 内部用 wd-action-sheet 承载弹层，它的默认层级只有 15。
 *   而统计页底部有两个层级高得多的东西：悬浮底栏（AppTabBar，300）
 *   和「+」记账按钮（QuickAddBar，600）。
 *   15 小于 300，弹层就被底栏和「+」压住了 ——
 *   表现为日期面板下半截被遮，或者点了没反应（点到的其实是底栏）。
 *
 * ★ 为什么是 1100 而不是 9999 ★
 *   本项目的弹层层级排过序（数字从大到小）：
 *     DateFilterBar 的日历（1100） > AppDialog（1000）
 *       > UpdateDialog（900） > QuickAddBar（600） > AppTabBar（300）
 *   日历是「用户主动点开、必须能操作」的临时弹层，应该盖住所有常驻 UI；
 *   但系统原生的日期轮 / 键盘层级更高，不在这个体系里。
 */
const CALENDAR_Z_INDEX = 1100

/** 把毫秒时间戳转成 YYYY-MM-DD（按本地时区，不能用 toISOString） */
function tsToDay(ts) {
  return toDayKey(new Date(ts))
}

/**
 * 某个预设对应的区间。
 *
 * ★ 为什么月/年用日历运算而不是天数乘法 ★
 *   「近一月」按 30 天算会落在 2 月时差一天，
 *   按日历减一个月再 +1 天才是用户的直觉（3-15 往前一月是 2-15）。
 *   这里统一用 Date 的月份/年份回退，再补一天含住当天。
 */
function presetRange(key) {
  const today = new Date()
  const todayKey = toDayKey(today)
  if (key === 'week') return { startDay: shiftDay(todayKey, -6), endDay: todayKey }
  if (key === 'month') return { startDay: shiftDay(todayKey, -29), endDay: todayKey }
  if (key === 'halfYear') {
    const d = new Date(today.getFullYear(), today.getMonth() - 6, today.getDate() + 1)
    return { startDay: toDayKey(d), endDay: todayKey }
  }
  if (key === 'year') {
    const d = new Date(today.getFullYear() - 1, today.getMonth(), today.getDate() + 1)
    return { startDay: toDayKey(d), endDay: todayKey }
  }
  if (key === 'fiveYear') {
    const d = new Date(today.getFullYear() - 5, today.getMonth(), today.getDate() + 1)
    return { startDay: toDayKey(d), endDay: todayKey }
  }
  return { startDay: '', endDay: '' }
}

export default {
  name: 'DateFilterBar',
  components: { DateRangePicker, DropdownArrow },
  props: {
    /** 'period'（年月日筛选）| 'custom'（自定义筛选） */
    mode: { type: String, default: 'period' },
    /** 年月日筛选的三级选择 { year, month, day } */
    modelValue: { type: Object, default: () => ({ year: 0, month: 0, day: 0 }) },
    /** 自定义区间的开始日 YYYY-MM-DD */
    startDay: { type: String, default: '' },
    /** 自定义区间的结束日 YYYY-MM-DD */
    endDay: { type: String, default: '' }
  },
  // ★ 事件名不能与原生事件同名（change / confirm / select 都在黑名单里）★
  emits: [
    'update:mode', 'mode-change',
    'update:modelValue', 'range-change',
    'update:startDay', 'update:endDay', 'custom-change'
  ],
  setup(props, { emit }) {
    const periodRef = ref(null)
    /** 区间日历（type="daterange"）的实例 */
    const rangeCalRef = ref(null)

    /**
     * 最晚可选：今天 23:59:59。
     *
     * ★ 为什么掐到今天 ★
     *   未来的账还没发生，允许选未来只会让用户选出一段没数据的时间，
     *   然后误以为筛选坏了。
     */
    const maxDate = computed(() => {
      const now = new Date()
      return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59).getTime()
    })

    /**
     * 最早可选：5 年前的 1 月 1 日。
     *
     * ★ 为什么是 5 年 ★
     *   预设里有「近五年」，min-date 必须盖得住它，
     *   否则日历打开时会被压到边界、翻不到那么早（记账面板踩过
     *   「只能选本月」那个坑，原因就是 min-date 用了组件默认的 6 个月前）。
     */
    const minDate = computed(() => new Date(new Date().getFullYear() - 5, 0, 1).getTime())

    /**
     * 区间日历的 v-model：两个毫秒时间戳的数组
     *
     * ★ 为什么是数组 ★
     *   wd-calendar 的 type="daterange" 下，value 就是 [startTs, endTs]。
     *   单日历才是单个 number。
     */
    const rangeValue = ref([Date.now(), Date.now()])

    /** 自定义筛选左侧预设下拉是否展开 */
    const presetOpen = ref(false)

    /**
     * 左边下拉当前应该显示哪一项 —— 反推出来的。
     *
     * 「自定义」永远能兜住：任何不等于预设的区间都会落到它上面。
     * 用户手动改完日期，这里自然就变成「自定义」了。
     */
    const activePresetKey = computed(() => {
      if (!props.startDay || !props.endDay) return 'custom'
      for (const p of PRESETS) {
        if (p.key === 'custom') continue
        const r = presetRange(p.key)
        if (r.startDay === props.startDay && r.endDay === props.endDay) return p.key
      }
      return 'custom'
    })

    const activePresetLabel = computed(() => {
      const hit = PRESETS.find((p) => p.key === activePresetKey.value)
      return hit ? hit.label : '自定义'
    })

    /**
     * 区间格子里显示的文字
     *
     * ★ 必须显示年月日（用户本轮第 3 条）★
     *   用户原话：「日期自定义选择的那个上面要显示年月日，
     *   现在只显示月日」。
     *
     * ★ 为什么上一版只写了月日 ★
     *   当时担心一行挤（预设下拉 + 两个完整日期 = 20 个字符）。
     *   但那个担心是错的：
     *     · 两个独立日期格已经合成一个区间格，空间翻倍；
     *     · 用户看不到年份时，无法判断「10/1 → 10/31」是哪年，
     *       跳年份选区间（如 2025/12 → 2026/2）更是一头雾水。
     *
     * ★ 为什么用斜杠而不用横杠 ★
     *   横杠日期（YYYY-MM-DD）在一行里会出现 4 个横杠，
     *   再加上区间箭头的横杠就分不清哪个是分隔符、
     *   哪个是「到」。斜杠日期 + 箭头区间很容易读。
     */
    const rangeText = computed(() => {
      if (!props.startDay && !props.endDay) return '选择日期区间'
      if (!props.startDay) return `至 ${fullDay(props.endDay)}`
      if (!props.endDay) return `${fullDay(props.startDay)} 起`
      return `${fullDay(props.startDay)} → ${fullDay(props.endDay)}`
    })

    /** YYYY-MM-DD -> YYYY/MM/DD（显示用，不参与比较） */
    function fullDay(day) {
      if (!day) return ''
      return String(day).replace(/-/g, '/')
    }

    /* ------------------------------------------------------ 交互 */

    function pickMode(next) {
      if (props.mode === next) return
      closePreset()
      emit('update:mode', next)
      emit('mode-change', next)
    }

    function onPeriodChange(sel) {
      emit('update:modelValue', sel)
      emit('range-change', sel)
    }

    /**
     * 切换左边预设下拉。
     *
     * ★ 选「自定义」要能真的选中（bug 修复）★
     *
     * ★ 用户反馈 ★
     *   「现在我在自定义筛选左边，无法选中「自定义」这一栏」。
     *
     * ★ 为什么会无法选中 ★
     *   旧写法对 custom 直接 return（当时的理由是「它不是一个区间」）。
     *   但顾客从「近一周」切到「自定义」时，他期望的是
     *   **马上去手动选日期**；什么都不发生就像“这个选项坏了”。
     *   而且下拉里已经显示了「近一周」，用户点「自定义」后
     *   发现标题还是「近一周」—— 看起来就是没选上。
     *
     * ★ 现在的行为 ★
     *   选「自定义」→ 直接弹出区间日历让用户手动选。
     *   不清空已有日期（清空会把用户刚选好的区间弄丢），
     *   也不提交任何新值 —— 用户选完日历才算真正改了区间。
     */
    /** 收起预设下拉 */
    function closePreset() {
      presetOpen.value = false
    }

    /* ---------------------------------------------------- 弹层栈 */

    /**
     * ★ 侧滑返回 / 返回键先收起弹层（用户反馈）★
     *
     * wd-calendar 的区间面板是组件内部弹层，不是独立页面；
     * 页面 onBackPress 只认 layerStack 里登记过的弹层，
     * 不登记就会被当成「没弹层」直接退出页面。
     *
     * 两处都登记：
     *   · 自定义筛选左侧的预设下拉（点遮罩可关，但侧滑也需要能关）；
     *   · wd-calendar 区间面板（open 时登记，cancel / confirm / 卸载时摘掉）。
     */
    let presetUnreg = null
    let calendarUnreg = null

    function unregisterPresetLayer() {
      if (presetUnreg) {
        presetUnreg()
        presetUnreg = null
      }
    }

    function unregisterCalendarLayer() {
      if (calendarUnreg) {
        calendarUnreg()
        calendarUnreg = null
      }
    }

    watch(presetOpen, (open) => {
      if (open) {
        unregisterPresetLayer()
        presetUnreg = pushLayer(() => closePreset(), 'datePreset')
      } else {
        unregisterPresetLayer()
      }
    })

    /** 区间日历打开：登记弹层，返回键 / 侧滑先关它 */
    function onCalendarOpen() {
      unregisterCalendarLayer()
      calendarUnreg = pushLayer(() => {
        if (rangeCalRef.value && typeof rangeCalRef.value.close === 'function') {
          rangeCalRef.value.close()
        } else {
          unregisterCalendarLayer()
        }
      }, 'dateRangeCalendar')
    }

    /** 区间日历取消（点遮罩 / 返回键关掉）：从栈里摘掉 */
    function onCalendarCancel() {
      unregisterCalendarLayer()
    }

    onUnmounted(() => {
      unregisterPresetLayer()
      unregisterCalendarLayer()
    })

    /** 点预设格：展开 / 收起 */
    function togglePreset() {
      presetOpen.value = !presetOpen.value
    }

    /**
     * 选中预设
     *
     * ★ 选「自定义」要能真的选中（bug 修复）★
     *   选它时直接打开区间日历让用户手动选；不清空已有日期，
     *   也不提交新值 —— 用户选完日历才算真正改了区间。
     */
    function pickPreset(preset) {
      if (!preset) return
      closePreset()
      if (preset.key === 'custom') {
        openCalendar()
        return
      }
      const r = presetRange(preset.key)
      commit(r.startDay, r.endDay)
    }

    /**
     * 打开区间日历
     *
     * ★ 必须先把当前区间喂给日历再 open ★
     *   否则打开时会停在今天，而不是用户已选的那段，
     *   再选一遍时看着像「上次选的没记住」。
     *
     * ★ 两端都没选时给一个合理的初始区间 ★
     *   不能给 [今天, 今天]：那样一打开就显示「选了今天一天」，
     *   用户会以为自己已经选过了。
     *   用「近一个月」作为初始视图最符合记账习惯（大多数人看的就是最近一个月）。
     */
    async function openCalendar() {
      closePreset()
      const a = props.startDay ? parseDayKey(props.startDay).getTime() : null
      const b = props.endDay ? parseDayKey(props.endDay).getTime() : null
      if (a && b) {
        rangeValue.value = [Math.min(a, b), Math.max(a, b)]
      } else {
        const today = new Date()
        const start = new Date(today.getFullYear(), today.getMonth() - 1, today.getDate())
        rangeValue.value = [start.getTime(), today.getTime()]
      }
      /*
       * ★ 等子组件的 prop 更新完再 open ★
       *   rangeValue 是 v-model，给 ref 赋值后 wd-calendar 的
       *   calendarValue 要等一次渲染才同步。同步调 open() 的话，
       *   它内部的 lastCalendarValue 会拿到旧值（甚至是 null），
       *   随后 props 更新又覆盖一次 —— 表现就是「日历打开了，
       *   但区间选不上 / 一选就回退」。筛选条件变化会触发整页重渲染，
       *   这个时序问题更容易出现，所以必须 await nextTick。
       */
      await nextTick()
      if (rangeCalRef.value && typeof rangeCalRef.value.open === 'function') {
        rangeCalRef.value.open()
      }
    }

    /**
     * 区间选完点确定
     *
     * ★ value 是长度 2 的数组 ★
     *   空数组 / 只选了一天时不提交（区间还没成型，
     *   提交一个单日区间反而打乱用户的选择）。
     */
    function onRangeConfirm({ value }) {
      unregisterCalendarLayer()
      const arr = Array.isArray(value) ? value : []
      if (arr.length < 2 || !arr[0] || !arr[1]) return
      commit(tsToDay(arr[0]), tsToDay(arr[1]))
    }

    /**
     * 提交自定义区间。
     *
     * ★ 起止颠倒在这里交换 ★
     *   用户先选结束再改开始，很容易选出「开始 > 结束」；
     *   不交换的话查询结果永远是空，看着像「这段没数据」。
     *   交换只做这一处 —— 页面那边直接采用，不重复判断。
     */
    function commit(start, end) {
      let a = start
      let b = end
      if (a && b && a > b) {
        const t = a
        a = b
        b = t
      }
      emit('update:startDay', a)
      emit('update:endDay', b)
      emit('custom-change', { startDay: a, endDay: b })
    }

    /**
     * 收起所有下拉（给页面用）
     *
     * ★ 用来干什么 ★
     *   全部交易页的「筛选」按钮弹面板前要先收日期下拉，
     *   否则悬浮的下拉面板会盖在筛选面板上面。
     *   以前页面直接调 DateRangePicker 的 collapse()，
     *   现在中间隔了一层组件，得把这个方法透传出去。
     */
    function collapse() {
      closePreset()
      if (periodRef.value && typeof periodRef.value.collapse === 'function') {
        periodRef.value.collapse()
      }
      /*
       * ★ 不在这里 close 区间日历 ★
       *   区间日历是模态弹层，打开时筛选按钮/更多筛选按钮被遮罩盖住，
       *   用户根本点不到 —— 能走到这里的只可能是「日历本来就没开」。
       *   对没打开的 wd-calendar 调 close() 会启动一个 250ms 的
       *   「恢复上次值」定时器，之后真正打开日历时它会把刚喂进去的
       *   区间覆盖掉，表现成「日期区间选不上」。所以这里只收
       *   年月日下拉，不动模态日历。
       */
    }

    return {
      CALENDAR_Z_INDEX,
      periodRef, rangeCalRef, rangeValue, presetOpen,
      minDate, maxDate, PRESETS,
      activePresetKey, activePresetLabel, rangeText,
      pickMode, onPeriodChange, togglePreset, closePreset, pickPreset, openCalendar,
      onRangeConfirm, onCalendarOpen, onCalendarCancel,
      collapse
    }
  }
}
</script>

<style scoped>
/*
 * ★ 这里绝对不能写 z-index ★
 *
 *   踩过的坑（用户报「日期弹层显示在下层」两次）：
 *   之前给 .dfb 写了 `position: relative; z-index: 5`，
 *   本意是让年月日筛的那个下拉面板别被下面的列表盖住。
 *   但 `position` + `z-index` 会**创建一个层叠上下文**，
 *   于是 wd-calendar 弹层即便自己写了 z-index: 1100，
 *   也只是在这个 5 的上下文里排第一 ——
 *   跟页面上的底栏（300）、「+」按钮（600）比，整个子树还是 5，照样被压。
 *
 *   z-index 只对「同一个层叠上下文里的兄弟」有意义。
 *   所以这里不能设；需要浮起来的元素（DateRangePicker 的下拉面板、
 *   日历弹层）各自去跟页面级比层级。
 */
.dfb {
  position: relative;
}

/*
 * ★ 筛选方式切换的样式不在这里 ★
 *   .mode-toggle / .mode-tag 的规则写在 App.vue 的全局 <style> 里，
 *   和统计页的分段切换、分类管理页的支出/收入切换共用同一套。
 *
 *   原因：这三个控件本来是「同款」的，却各写了一份；浅色模式下
 *   底槽(--app-card-2)和选中块(--app-card)差不到 2% 亮度，
 *   三处一起变得看不出来。样式只留一份，改一次三处同步，
 *   也就不会再出现「这个页面像按钮、那个页面像一行字」。
 *
 *   ★ 为什么这里一行都不留 ★
 *     scoped 样式带有 [data-v-xxx] 属性选择器，特异性比 App.vue 的
 *     全局规则高 —— 只要这里还留着旧的那几条，全局新样式就压不过它，
 *     等于白改。所以必须删干净，而不是「先留着反正会被覆盖」。
 */
.dfb .mode-toggle {
  /* 只补这一处布局差异：切换条与下方内容之间留出间距 */
  margin-bottom: 12rpx;
}

/*
 * 自定义筛选：一行三格「预设 ▾ ｜ 开始日期 ｜ 结束日期」
 *
 * ★ 与年月日筛选那一行逐项对齐（用户要求「做到高度一致」）★
 *   .drp-bar 的实际参数（components/DateRangePicker.vue:229-253）：
 *     background var(--app-card) / border-radius 16rpx / overflow hidden
 *     .drp-cell 高度 72rpx、flex:1、居中、gap 8rpx、border-right 1rpx 分隔
 *   这里照抄同一组数值，所以两个 tab 切来切去时高度、圆角、分隔线完全一样，
 *   下面的内容不会因为换了个 tab 就上下跳一下。
 */
.custom-row {
  position: relative;
  /*
   * 与 DateRangePicker 的 .drp 同层级：高于页面滚动内容、低于弹层。
   * 下拉面板需要溢出 .custom-row，所以 overflow 不能是 hidden。
   */
  z-index: 5;
  display: flex;
  align-items: center;
  background-color: var(--app-card);
  border-radius: 16rpx;
  overflow: visible;
}

.custom-preset,
.custom-cell {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8rpx;
  /*
   * ★ 从 72rpx 收到 60rpx（用户本轮第 2 条）★
   *   必须与 components/DateRangePicker.vue 的 .drp-cell 保持一致 ——
   *   否则切换「年月日 / 自定义」时下面的内容会上下跳一下。
   *   （这两个值本来就是一对，历史上拄得写两遍 —— 改一个就必须改另一个。）
   */
  /* 与 components/DateRangePicker.vue 的 .drp-cell 保持同值（本轮再收到 52rpx） */
  height: 52rpx;
  padding: 0 16rpx;
}

/* 预设下拉固定宽度：它是「模式」不是「日期」，不需要和日期格平分 */
.custom-preset {
  position: relative;
  z-index: 3;
  flex: none;
  width: 168rpx;
  border-right: 1rpx solid var(--app-line);
}

.custom-preset.is-open .preset-text {
  color: var(--app-primary);
  font-weight: 600;
}

/* 预设下拉遮罩：和 DateRangePicker 的 .drp-mask 同一层级/行为 */
.preset-mask {
  position: fixed;
  left: 0;
  right: 0;
  top: 0;
  bottom: 0;
  /*
   * 比页面滚动区（z-index:1）高一级：
   * 统计页 / 全部交易页的滚动内容现在有独立层级，
   * 遮罩若还是 1 会和内容同级，点空白处可能关不掉下拉。
   * 仍低于库弹层默认的 15，不改变原有浮层关系。
   */
  z-index: 2;
}

/* 预设下拉面板：和 .drp-panel 同一套卡片、阴影、圆角 */
.preset-panel {
  position: absolute;
  left: 0;
  right: 0;
  top: 100%;
  z-index: 3;
  margin-top: 8rpx;
  background-color: var(--app-card);
  border-radius: 16rpx;
  box-shadow: 0 8rpx 24rpx rgba(0, 0, 0, 0.12);
  overflow: hidden;
}

.preset-panel-scroll {
  max-height: 520rpx;
}

.preset-opt {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 22rpx 28rpx;
  border-bottom: 1rpx solid var(--app-line);
}

.preset-opt:last-child {
  border-bottom: none;
}

.preset-opt-label {
  font-size: 27rpx;
  color: var(--app-text);
}

.preset-opt.is-active .preset-opt-label {
  color: var(--app-primary);
  font-weight: 600;
}

.preset-opt-check {
  font-size: 26rpx;
  color: var(--app-primary);
}

.custom-cell {
  flex: 1;
  min-width: 0;
  border-right: 1rpx solid var(--app-line);
}

/*
 * ★ 区间格不要右边框 ★
 *   下拉已经有一条 border-right，
 *   区间格是最后一个，再加就是双线（看上去像多了一个空列）。
 */
.custom-range {
  border-right: none;
}

.preset-inner {
  display: flex;
  align-items: center;
  gap: 6rpx;
}

.preset-text {
  font-size: 26rpx;
  color: var(--app-text-2);
}

.custom-value {
  font-size: 26rpx;
  color: var(--app-text-2);
}

.custom-value.placeholder {
  color: var(--app-text-3);
}
</style>
