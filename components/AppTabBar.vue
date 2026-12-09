<template>
  <view
    v-show="!visuallyHidden"
    class="tabbar-host"
    :class="{ pressing }"
    :style="hostStyle"
  >
    <!--
      圆角悬浮底栏
      ★ 为什么不用原生 tabBar ★
        原生 tabBar 由系统绘制，做不了圆角、悬浮、留白、阴影，
        App 端也没有「自定义 tabBar」选项（只有小程序有 custom:true）。
        所以这里用原生 tabBar 只保留「页面切换」的能力（pages.json 里的声明），
        运行时把它隐藏掉（uni.hideTabBar），视觉全部由本组件负责。

      ★ 底栏和 + 按钮是「两块独立的悬浮块」★
        用户要求两者不要连在一起，所以这里是两个分开的圆角容器：
          · 左边 pill：4 个 tab 平分
          · 右边圆形：记账 +
        中间留出 GAP 的透明空隙，不共用一个外框。
    -->
    <view class="tabbar-row">
      <!-- 左：tab pill -->
      <view class="tabbar" :style="barStyle">
        <!-- ★ 滑块必须在 tab-item 之前渲染 ★
             它在每个 tab 里绝对定位、z-index 低于图标，
             靠 transform 横向位移到当前 tab 下面（见 .tab-slider）。
             放在后面也能显示，但会盖住图标，所以顺序有讲究。 -->
        <view class="tab-slider" :style="sliderStyle" />

        <view
          v-for="item in items"
          :key="item.name"
          class="tab-item"
          :class="{ active: item.active }"
          @click="onTabClick(item)"
        >
          <view
            v-if="item.active && isCustomTheme"
            class="tab-icon tab-icon-mask"
            :style="activeIconStyle(item)"
          />
          <image
            v-else
            class="tab-icon"
            :src="iconOf(item)"
            mode="aspectFit"
          />
          <!--
            ★ 图标和文字之间用显式占位块，而不是 <text> 的 margin-top ★
              部分 Android WebView 对行内 <text> 的垂直 margin 处理不一致，
              改 margin 可能完全看不出变化；空 view 参与 flex 布局，
              高度一定生效。
          -->
          <view class="tab-icon-gap" />
          <text class="tab-text">{{ item.text }}</text>
        </view>
      </view>

      <!-- 右：记账 + 按钮，独立圆形，与 pill 之间留空隙
           ★ 形状不变 ★ 还是圆形，高度与 pill 一致，视觉上齐平 -->
      <view
        class="tab-add"
        :class="{ pressing }"
        :style="{ backgroundColor: primaryColor }"
        @touchstart.stop.prevent="onTouchStart"
        @touchend.stop.prevent="onTouchEnd"
        @touchcancel.stop.prevent="onTouchCancel"
        @touchmove.stop.prevent="onTouchMove"
      >
        <text class="add-icon" :class="{ rotated: pressing }">+</text>

        <!-- 长按进度环：转满一圈即打开手动记账 -->
        <view v-if="pressing && holdEnabled" class="add-ring">
          <view class="add-ring-inner" :style="ringStyle" />
        </view>
      </view>
    </view>
  </view>
</template>

<script>
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useSettingStore } from '@/stores/setting.js'
import { TABBAR_ICON_VERSION, CUSTOM_THEME_KEY, glassVars } from '@/utils/theme.js'
import { hideNativeTabBar } from '@/utils/tabBar.js'
import { markStatsTabClick } from '@/utils/tabEnter.js'
import { subscribeLayerOpen } from '@/utils/layerStack.js'

/**
 * 长按触发时长（ms）
 * 与旧 FabButton 保持一致：300ms 按住即弹面板，不用等松手。
 */
const HOLD_MS = 300

/**
 * 四个 tab 的定义。
 *
 * ★ 必须与 pages.json 的 tabBar.list 顺序一致 ★
 *   点击时用 uni.switchTab 跳页面，路径写错会静默失败（不报错、不跳转）。
 *   scripts/check-tabbar.mjs 有一条断言在校验这一点。
 */
const TABS = [
  { name: 'home', text: '首页', path: '/pages/index/index' },
  { name: 'account', text: '账户', path: '/pages/account/index' },
  { name: 'stats', text: '统计', path: '/pages/stats/index' },
  { name: 'mine', text: '我的', path: '/pages/mine/index' }
]

export default {
  name: 'AppTabBar',
  props: {
    /**
     * 当前选中的 tab 名（home / account / stats / mine）。
     * 由各 tab 页自己传 —— 组件不猜当前路由，
     * 因为 uni-app 没有可靠的「同步获取当前页」接口。
     */
    current: { type: String, default: 'home' },
    /**
     * 长按 + 是否启用。
     * 「设置 → 记账按钮设置」里长按可以被设成「不响应」，
     * 这时连进度环和震动一起关掉——转完却什么都不发生比没反应更困惑。
     */
    holdEnabled: { type: Boolean, default: true },
    /**
     * 是否隐藏整个底栏（含 + 按钮）。
     *
     * ★ 什么时候要隐藏 ★
     *   记账面板（TxnPanel）、速记输入条（QuickAddBar）是全屏弹层，
     *   底栏留在下面会「露一角」在遮罩边缘，很碍眼。
     *   用户明确要求这两个场景把底栏一起收起来。
     *
     * ★ 和「永驻」不冲突 ★
     *   「永驻」指的是它不会因为滚动、滑动而消失；
     *   被全屏弹层盖住时收起来是正常的层级关系。
     */
    hidden: { type: Boolean, default: false }
  },
  /**
   * ★ 事件名不要用 tap / click ★
   *   它们是 uni-app 模板的原生事件别名，会与自定义 emit 撞车
   *   （旧 FabButton 踩过这个坑）。
   */
  emits: ['single-press', 'hold-start', 'hold-end', 'hold-cancel'],
  setup(props, { emit }) {
    const settingStore = useSettingStore()

    const pressing = ref(false)
    const progress = ref(0)

    /*
     * ★ 底栏自己的「有弹层打开」状态 ★
     *   记账面板 / 周期面板用的是 wd-popup，默认 z-index 只有 10，
     *   而底栏是 300 —— 只要底栏露出来，它一定压在弹层之上。
     *   历史上靠页面逐个传 :hidden 规避，新增分类 / 新增标签这类
     *   从别处叠出来的弹层一漏，底栏就浮上来了。
     *
     *   现在底栏直接订阅弹层栈：只要栈里还有任何弹层，就隐藏。
     *   graph 订阅在 setup 里注册，onUnmounted 时取消。
     */
    const layerOpen = ref(false)
    let unsubLayer = null

    /**
     * 最终是否隐藏 = 页面显式要求隐藏 || 有任何弹层打开。
     * 两者取或，页面传的 hidden 继续生效，但不再是唯一防线。
     */
    const visuallyHidden = computed(() => props.hidden || layerOpen.value)

    let startTs = 0
    let longFired = false
    let timer = null
    let rafTimer = null
    let startX = 0
    let startY = 0

    const primaryColor = computed(() => settingStore.primaryColor)

    /**
     * 把原生 webview / 页面背景同步到当前深浅色
     *
     * ★ 解决切 tab 第一帧闪白 ★
     *   页面 CSS 里的 `page` 背景拿不到 `.app-page` 上的 CSS 变量，
     *   新 webview 首帧会先露出浅色底。这里在底栏挂载时（首帧渲染前）
     *   就把页面背景设成与主题一致的纯色，切换时不至于先白一下。
     */
    function syncPageBackground() {
      const bg = settingStore.isDark ? '#000000' : '#F7F8FA'
      try {
        if (typeof uni !== 'undefined' && typeof uni.setBackgroundColor === 'function') {
          uni.setBackgroundColor({
            backgroundColor: bg,
            backgroundColorTop: bg,
            backgroundColorBottom: bg
          })
        }
      } catch (e) {}
      try {
        if (typeof plus !== 'undefined' && plus.webview &&
            typeof plus.webview.currentWebview === 'function') {
          const wv = plus.webview.currentWebview()
          if (wv && typeof wv.setStyle === 'function') wv.setStyle({ background: bg })
        }
      } catch (e) {}
    }

    // setup 阶段先藏一次原生底栏 / 同步背景，比 onShow 更早
    hideNativeTabBar()
    syncPageBackground()
    watch(() => settingStore.isDark, syncPageBackground)

    /**
     * 底栏玻璃质感：只负责传「颜色变量」，样式规则在 CSS 里。
     *
     * ★ 为什么拆成 CSS 变量，而不是全用内联样式 ★
     *   毛玻璃的关键是 backdrop-filter，但它在 App 端支持得很差：
     *     · iOS：14+ 的 WKWebView 才有
     *     · Android：多数系统 WebView 直接忽略
     *     · 小程序 / nvue：完全不支持
     *   不支持时，半透明底会「透出下面的内容却不模糊」，
     *   看起来是脏的、花的，比实色还难看。
     *   所以必须做降级：用 @supports 检测，支持才走真·毛玻璃，
     *   不支持就用不透明度更高的「仿玻璃」。
     *   @supports 管不到内联样式，所以颜色得走 CSS 变量。
     *
     * ★ 三个要素凑出玻璃感 ★
     *   1. 半透明底色 —— 让页面内容隐约透出来
     *   2. 模糊（支持时）—— 把透出来的糊成雾面
     *   3. 内高光描边 —— 玻璃边缘的折射，缺了就只是块半透明色
     */
    const barStyle = computed(() => glassVars(settingStore.isDark, { blur: '24rpx' }))

    /** 进度环描边比例 */
    const ringStyle = computed(() => ({
      background: `conic-gradient(${primaryColor.value} ${progress.value * 360}deg, transparent ${progress.value * 360}deg)`
    }))

    /** tab 列表（补上 active 标记） */
    const items = computed(() =>
      TABS.map((t) => ({ ...t, active: t.name === props.current }))
    )

    /**
     * 当前 tab 的序号（0..3）。
     * 找不到时退回 0，避免 current 传错导致滑块飞到屏幕外。
     */
    const currentIndex = computed(() => {
      const i = TABS.findIndex((t) => t.name === props.current)
      return i < 0 ? 0 : i
    })

    /**
     * 滑块位置与颜色。硬切，无动画。
     *
     * ★ 为什么不做动画 ★
     *   4 个 tab 是**不同 webview**，uni.switchTab 切换时本组件整个
     *   重新挂载。新页面的渲染发生在切换过程中，用户看不到；
     *   等看到时组件早已就位。所以「从上一格滑过来」在跨 webview 下
     *   根本不可观察 —— 前面几版（transition 位移、两段式位移、
     *   animation 入场）都验证过这一点。
     *   用户已明确要求「删除滑块动效，硬切即可」，这里就保持最简：
     *   没有 transition、没有 animation、没有跨页状态记忆。
     *
     * ★ 定位用 left ★
     *   `10rpx + 序号 × 单格宽`，单格宽 =(pill 宽 - 左右 padding) / 4。
     *   用 left 而不是 transform，因为 transform 可能被别的样式占用，
     *   而且 left 改动是即时的，正好符合「硬切」。
     */
    const sliderStyle = computed(() => {
      const dark = settingStore.isDark
      return {
        left: `calc(10rpx + ${currentIndex.value} * ((500rpx - 20rpx) / 4))`,
        /*
         * ★ 选中滑块：浅色/暗色都用主题色浅底 ★
         *   暗色原先写的是 rgba(255,255,255,0.14) ——
         *   纯白半透明叠在深色胶囊上，几乎看不出「选中了哪一格」。
         *   现在统一走 --app-primary-light（暗色下由 utils/theme.js 的
         *   tintOf() 按主题色算出 22% 的底色），深浅两套都能看出高亮，
         *   而且颜色跟着用户选的主题色走。
         */
        '--slider-color': settingStore.primaryLight,
        '--slider-highlight': dark
          ? 'inset 0 1rpx 0 rgba(255,255,255,0.16)'
          : 'inset 0 1rpx 0 rgba(255,255,255,0.85)'
      }
    })

    /**
     * 图标路径。
     *
     * ★ 复用 static/tabbar/ 下那套 PNG ★
     *   文件名带版本号（-v2），是覆盖安装时绕过原生位图缓存用的。
     *   现在图标由我们自己绘制，理论上不再走原生缓存；
     *   但路径保持一致，就不要为了「看起来没用了」再去改文件名。
     */
    function iconOf(item) {
      const dark = settingStore.isDark
      const preset = settingStore.settings.themePreset
      const suffix = dark ? '-dark' : ''
      if (item.active) {
        return `/static/tabbar/${item.name}-active-${preset}${TABBAR_ICON_VERSION}.png`
      }
      return `/static/tabbar/${item.name}${suffix}${TABBAR_ICON_VERSION}.png`
    }

    /**
     * 自定义主题色没有对应的选中态 PNG（预设色才是预生成的图片）。
     * 用一张灰色选中图当 alpha 遮罩，再铺上当前主色，就能得到任意颜色。
     */
    const isCustomTheme = computed(
      () => settingStore.settings.themePreset === CUSTOM_THEME_KEY
    )

    function activeIconStyle(item) {
      return {
        backgroundColor: settingStore.primaryColor,
        '--tab-icon-mask': `url("/static/tabbar/${item.name}-active-grey${TABBAR_ICON_VERSION}.png")`
      }
    }

    /* ------------------------------------------------------ tab 点击 */

    /**
     * 点 tab 切换页面。
     *
     * ★ 必须用 switchTab ★
     *   这 4 个页面在 pages.json 里声明为 tabBar 页，
     *   navigateTo / redirectTo 都会失败。
     *   点当前 tab 则什么都不做（避免重复通知原生栏重建页面）。
     */
    function onTabClick(item) {
      if (item.active) return
      /*
       * 切页前先把原生 tabBar 藏掉：
       * 否则系统会先画出原生栏，下一页 onShow 才隐藏，中间闪一条白栏。
       */
      hideNativeTabBar()
      /*
       * ★ 标记「统计」是用户从 tabBar 主动进入的 ★
       *   统计页 onShow 靠这个标记区分：
       *     tabBar 切过来 → 回到默认筛选；
       *     从子页面返回   → 保留当前筛选。
       */
      if (item.name === 'stats') markStatsTabClick()
      try {
        uni.switchTab({ url: item.path })
      } catch (e) {}
    }

    /* ------------------------------------------------------ 长按手势 */

    function clearTimer() {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    }

    function clearRaf() {
      if (rafTimer) {
        cancelAnimationFrame(rafTimer)
        rafTimer = null
      }
      progress.value = 0
    }

    /** 进度环逐帧推进 */
    function tick() {
      if (!pressing.value) return
      const elapsed = Date.now() - startTs
      progress.value = Math.min(elapsed / HOLD_MS, 1)
      if (progress.value < 1) {
        rafTimer = requestAnimationFrame(tick)
      }
    }

    function onTouchStart(e) {
      const t = e.touches && e.touches[0]
      if (t) {
        startX = t.clientX
        startY = t.clientY
      }
      startTs = Date.now()
      longFired = false
      pressing.value = true
      progress.value = 0

      // 长按被关掉：不启动计时器、不震动、不发 hold 事件，
      // 松手时按短按处理（短按仍然可用）
      if (!props.holdEnabled) return

      timer = setTimeout(() => {
        longFired = true
        try {
          uni.vibrateShort({ type: 'medium' })
        } catch (err) {}
        emit('hold-start')
        emit('hold-end')
        pressing.value = false
        clearRaf()
        clearTimer()
      }, HOLD_MS)

      if (typeof requestAnimationFrame === 'function') {
        rafTimer = requestAnimationFrame(tick)
      }
    }

    function onTouchEnd() {
      clearTimer()
      clearRaf()
      const delta = Date.now() - startTs
      const wasLong = props.holdEnabled && (longFired || delta >= HOLD_MS)

      if (wasLong) {
        // 到达阈值时已经自动触发过了，这里不重复
        if (!longFired) emit('hold-end')
      } else {
        emit('single-press')
      }
      longFired = false
      pressing.value = false
    }

    function onTouchCancel() {
      clearTimer()
      clearRaf()
      if (longFired) {
        longFired = false
        emit('hold-cancel')
      }
      pressing.value = false
    }

    function onTouchMove(e) {
      const t = e.touches && e.touches[0]
      if (!t) return
      // 手指明显移动 → 取消长按
      const dx = Math.abs(t.clientX - startX)
      const dy = Math.abs(t.clientY - startY)
      if (dx > 30 || dy > 30) {
        clearTimer()
        clearRaf()
        if (longFired) {
          longFired = false
          emit('hold-cancel')
        }
        pressing.value = false
      }
    }

    /**
     * 键盘高度。
     *
     * ★ 为什么需要它 ★
     *   pages.json 里 softinputMode 是 adjustResize：
     *   键盘弹出时 webview 会**整体收缩**，高度变小。
     *   底栏是 position: fixed + bottom: 0，
     *   它贴在 webview 底部 —— webview 一收缩，底栏就被顶上去了，
     *   表现就是「tabbar 和 + 跟着键盘上移」，看着像粘在键盘上。
     *
     * ★ 平时不会看到这个问题 ★
     *   短按/长按打开弹层时，底栏已经被 hidden 收起来了
     *   （见 pages/index/index.vue 的 :hidden 绑定）。
     *   但万一某个场景没藏到（比如将来的页内输入框），
     *   这里用「键盘高度反向偏移」兜住：把底栏往下推回去，
     *   让它待在屏幕底部原地不动。
     *
     * 注意不要和 QuickAddBar 的定位逻辑搞混：
     *   输入条是**主动**贴到键盘上方（它要跟着键盘走）；
     *   底栏是**保持原位**（它不应该跟着键盘走）。
     */
    const keyboardHeight = ref(0)

    /**
     * 宿主样式。
     *
     * ★★★ 必须永远返回对象，不能返回 null ★★★
     *   根节点是 v-show="!hidden" + :style="hostStyle"。
     *   v-show 的隐藏靠内联 `display: none`；
     *   而 Vue 的 patchStyle 在「这次是 null、上次是对象」时会走
     *   `el.removeAttribute('style')`，把 display:none 一起抹掉，
     *   而且 hidden 没变化、v-show 不会重新执行 —— 底栏就冒出来了。
     *
     *   真机复现路径（用户截图）：
     *     打开记账面板（hidden=true，底栏藏好）
     *     → 点备注 → 键盘弹出（hostStyle 变成 {transform}）
     *     → 收起键盘（hostStyle 回到 null）→ removeAttribute('style')
     *     → display:none 被删 → 底栏盖在面板底部。
     *
     *   所以无键盘时也返回空对象，只清 transform，不碰整个 style 属性。
     */
    const hostStyle = computed(() => {
      // 键盘弹出时往下顶回去，抵消 webview 收缩带来的上移
      return keyboardHeight.value > 0
        ? { transform: `translateY(${keyboardHeight.value}px)` }
        : {}
    })

    function bindKeyboard() {
      try {
        if (typeof uni.onKeyboardHeightChange === 'function') {
          uni.onKeyboardHeightChange((res) => {
            keyboardHeight.value = res.height || 0
          })
        }
      } catch (e) {}
    }

    onMounted(() => {
      // 首帧后再补一次：原生 tabBar 偶尔在 setup 时还没建好
      hideNativeTabBar()
      syncPageBackground()
      bindKeyboard()
      // 订阅弹层栈：有任何弹层打开时把底栏收起来（见 layerOpen 的注释）
      unsubLayer = subscribeLayerOpen((open) => {
        layerOpen.value = open
      })
    })

    onUnmounted(() => {
      if (unsubLayer) {
        unsubLayer()
        unsubLayer = null
      }
    })

    return {
      items, primaryColor, barStyle, ringStyle, sliderStyle, pressing,
      hostStyle,
      visuallyHidden,
      iconOf, isCustomTheme, activeIconStyle, onTabClick,
      onTouchStart, onTouchEnd, onTouchCancel, onTouchMove
    }
  }
}
</script>

<style scoped>
/*
 * 宿主容器：固定在底部，只负责「贴底 + 让内容居中」。
 *
 * ★ 不再用 left:0 + right:0 铺满 ★
 *   铺满时内部 pill 会被拉成一条横条（之前的 flex:1 就是这么变的），
 *   看着像「原生底栏换了个皮」，没有悬浮感。
 *   现在用 left/right 双向 auto 让容器宽度由内容决定、水平居中，
 *   两侧留出页面背景，才是浮起来的一小块。
 *
 * ★ z-index 要比页面内容和大部分弹层高，但低于全屏记账面板 ★
 *   记账面板是 wd-popup（z-index 默认 500+），
 *   底栏 300 —— 面板打开时盖住底栏，底栏本身不消失。
 */
.tabbar-host {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 300;
  /* 内容整体居中；padding 只负责离屏幕底边和安全区的距离 */
  display: flex;
  justify-content: center;
  padding: 0 24rpx calc(env(safe-area-inset-bottom) + 16rpx) 24rpx;
  /* 容器不吃触摸事件，只有内部两块吃，避免整条透明区域挡点击 */
  pointer-events: none;
}

/*
 * 横向排布：左 pill + 右圆按钮，两者**分开**且整体居中。
 *
 * ★ gap 是这一版的关键 ★
 *   用户明确要求「tabbar 和 + 按钮不要连在一起」，
 *   所以这里不用「一个大外框里塞两半」的做法，
 *   而是两个独立浮块 + 中间 20rpx 的透明间隔。
 *
 * ★ 不撑满宽度 ★
 *   以前 pill 用 flex:1 吃满剩余空间，看着像一条「通到底的横条」，
 *   失去悬浮感。现在整体居中、pill 给固定宽度，
 *   两侧露出页面背景，才是「浮起来的一块」。
 */
.tabbar-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 20rpx;
  pointer-events: none;
}

/*
 * 左：4 个 tab 的胶囊
 *
 * ★ 圆角用 999rpx（全圆角胶囊），不用固定值 ★
 *   右侧 + 按钮是正圆（border-radius: 50%），
 *   曲率 = 直径的一半。pill 用 999rpx 后半径也自动等于高度的一半，
 *   两端正好是半圆，和圆按钮的弧度看起来才是一套的。
 *
 * ★ 高度保持 96rpx（用户要求）★
 *   文字加回来了，但字号压到 18rpx：
 *   42 图标 + 2 间距 + 18 文字 ≈ 62rpx，96rpx 仍能从容放下，
 *   整体高度维持上一版降低后的尺寸。
 *
 * ★ 宽度 500rpx（不顶到两边）★
 *   4 格各 120rpx，图标与文字仍然宽松；
 *   加上右侧 96rpx 的 + 按钮后，整组仍水平居中，
 *   左右各留出约 67rpx 页面背景，悬浮感更明显。
 */
.tabbar {
  position: relative;
  width: 500rpx;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  height: 96rpx;
  border-radius: 999rpx;
  border-width: 1rpx;
  border-style: solid;
  border-color: var(--glass-border, rgba(0, 0, 0, 0.05));
  /*
   * ★ 默认走「仿玻璃」：不透明度高，不依赖模糊 ★
   *   支持 backdrop-filter 时下面那段 @supports 会覆盖成真玻璃。
   *   先写降级版是刻意的 —— 不支持模糊的设备占相当比例，
   *   与其让它们「透出内容但不糊」显脏，不如直接给干净的高不透明底。
   */
  background-color: var(--glass-bg-solid, rgba(255, 255, 255, 0.96));
  box-shadow: var(--glass-shadow, 0 12rpx 40rpx rgba(0, 0, 0, 0.1));
  padding: 0 10rpx;
  /* 只有 pill 本体吃点击 */
  pointer-events: auto;
}

/* 深浅色兜底：首帧变量还没套上时，也不要先闪一块白 */
@media (prefers-color-scheme: dark) {
  .tabbar {
    background-color: var(--glass-bg-solid, rgba(28, 28, 30, 0.94));
  }
}

/*
 * ★ 真·毛玻璃：只在支持 backdrop-filter 的环境生效 ★
 *
 * 覆盖顺序很重要：
 *   上面先给了高不透明度的 --glass-bg-solid 兜底，
 *   这里再换成更透的 --glass-bg + blur。
 *   如果浏览器支持 @supports 但不支持 backdrop-filter 的模糊
 *   （安卓 WebView 常见），这条规则不会命中，仍走兜底。
 *
 * saturate(180%) 是把透出来的颜色「提纯」一下，
 * 否则糊完会发灰 —— iOS 的毛玻璃就是这个配比。
 */
@supports ((-webkit-backdrop-filter: blur(1px)) or (backdrop-filter: blur(1px))) {
  .tabbar {
    background-color: var(--glass-bg, rgba(255, 255, 255, 0.70));
    -webkit-backdrop-filter: saturate(180%) blur(var(--glass-blur, 24rpx));
    backdrop-filter: saturate(180%) blur(var(--glass-blur, 24rpx));
  }
}

/*
 * ★ 选中滑块：全圆角胶囊，铺满整格。硬切，无动画。★
 *
 * ★ 为什么没有动画 ★
 *   4 个 tab 是不同 webview，切页时本组件整个重新挂载。
 *   transition 要「属性变化」才触发，而新组件一出生就在目标位置；
 *   animation 的入场效果虽然每次都会播，但用户明确要求「硬切即可」，
 *   所以这里一律不做 —— 没有 transition、没有 animation、
 *   也没有跨页位置记忆。
 *
 * ★ 定位用 left（内联 style 提供）★
 *   `10rpx + 序号 × 单格宽`，单格宽 = (pill 宽 - 左右 padding) / 4。
 *
 * ★ 尺寸：宽度正好一格，高度 84rpx ★
 *   96 格高上下各留 6rpx 呼吸，饱满但不顶边。
 *
 * z-index 必须低于 .tab-item，否则会盖住图标。
 */
.tab-slider {
  position: absolute;
  top: 50%;
  left: 10rpx;
  /* 单格宽 = (pill 宽 - 左右 padding) / 4 */
  width: calc((500rpx - 20rpx) / 4);
  /* 高度几乎铺满整格，只留 6rpx 呼吸 */
  height: 84rpx;
  margin-top: -42rpx;
  /*
   * 全圆角胶囊：半径自动等于高度一半，两端是完整半圆，
   * 与外面胶囊的端部弧度是同一套语言。
   */
  border-radius: 999rpx;
  background-color: var(--slider-color, transparent);
  box-shadow: var(--slider-highlight, none);
  /* 硬切：确保没有任何动画残留 */
  transition: none;
  animation: none;
  pointer-events: none;
  z-index: 0;
}

.tab-item {
  position: relative;
  z-index: 1;
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  /* 点击反馈由图标透明度 / 缩放体现，不做整块缩放，避免抖动 */
}

/*
 * 图标尺寸
 * ★ 42rpx ≈ 21px ★
 *   96rpx 的胶囊里要同时放图标 + 一行小字：
 *   42 + 6（间距）+ 18 = 66rpx，上下还有 15rpx 余量。
 *   原生素材是 81px 画布，缩到 42rpx 仍然清晰。
 *
 * ★ 硬切，无过渡 ★
 *   用户要求「删除滑块动效，硬切即可」，所以图标也不再做
 *   淡入淡出与缩放：切 tab 时颜色和图标立即切换到位。
 *   未选中态略淡、略小，选中态恢复 —— 这个静态层级差保留，
 *   它不产生动画，只是让选中项更突出。
 */
.tab-icon {
  width: 42rpx;
  height: 42rpx;
  pointer-events: none;
  opacity: 0.82;
  transform: scale(0.94);
}

/*
 * ★ 深色模式：阻止 WebView 对四个 tab 图标做不同的自动反色 ★
 *   四个未选中图标本来都是同一个灰度 #A1A1A6，
 *   但 Android WebView 的强制深色会按图片内容分别处理，
 *   账户这种大面积实心图标会变亮、线条图标则变暗，看起来有色差。
 *   声明 color-scheme: dark 后，这块图标被当作已经是深色内容，
 *   不再参与自动反色，四个图标恢复同一灰度。
 *   （和头像反色是同一类问题，见 App.vue 的 avatar 规则。）
 */
.wot-theme-dark .tab-icon {
  color-scheme: dark;
}

.tab-item.active .tab-icon {
  opacity: 1;
  transform: scale(1);
}

/* 自定义主题色：用灰色选中图做 alpha 遮罩，背景色由主色填充 */
.tab-icon-mask {
  display: block;
  -webkit-mask-image: var(--tab-icon-mask);
  -webkit-mask-size: contain;
  -webkit-mask-repeat: no-repeat;
  -webkit-mask-position: center;
  mask-image: var(--tab-icon-mask);
  mask-size: contain;
  mask-repeat: no-repeat;
  mask-position: center;
}

/* 图标与文字的间距：用空 view 占位，保证所有 WebView 都生效 */
.tab-icon-gap {
  width: 1rpx;
  height: 6rpx;
  flex-shrink: 0;
  pointer-events: none;
}

/* 文字加回来，但缩小到 18rpx（用户要求：高度不变、字小一点） */
.tab-text {
  margin-top: 0;
  font-size: 18rpx;
  line-height: 1;
  color: var(--app-text-3);
  pointer-events: none;
}

.tab-item.active .tab-text {
  color: var(--app-primary);
  font-weight: 600;
}

/* ------------------------------------------------------ + 按钮 */

/*
 * ★ 形状不变：还是圆形 ★
 *   它是**独立的一块**，不和左边 pill 连成一条。
 *   直径与 pill 高度相同（96rpx），所以两块上下齐平。
 *
 * ★ 圆角与 pill 的统一关系 ★
 *   border-radius: 50% 时，半径 = 96 / 2 = 48rpx。
 *   pill 用 999rpx 封顶后半径同样是「高度的一半」= 48rpx。
 *   两者曲率相同，看起来才是一套的 —— 改这里的高度时，
 *   pill 的 999rpx 会自动跟着对齐，无需同步改数字。
 */
.tab-add {
  position: relative;
  width: 96rpx;
  height: 96rpx;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  box-shadow: 0 6rpx 18rpx rgba(0, 0, 0, 0.18);
  transition: transform 0.18s ease, box-shadow 0.18s ease;
  /* 独立浮块：自己吃点击 */
  pointer-events: auto;
}

.tabbar-host.pressing .tab-add,
.tab-add:active {
  transform: scale(1.06);
}

.add-icon {
  color: #ffffff;
  font-size: 56rpx;
  font-weight: 300;
  line-height: 1;
  margin-top: -4rpx;
  transition: transform 0.18s ease;
}

.add-icon.rotated {
  transform: rotate(45deg);
}

/* 长按进度环：绕着按钮画一圈，走满即打开面板 */
.add-ring {
  position: absolute;
  top: 0;
  left: 0;
  width: 96rpx;
  height: 96rpx;
  z-index: 1;
  pointer-events: none;
}

.add-ring-inner {
  width: 100%;
  height: 100%;
  border-radius: 50%;
  -webkit-mask: radial-gradient(circle, transparent 52rpx, #000 54rpx);
  mask: radial-gradient(circle, transparent 52rpx, #000 54rpx);
}
</style>
