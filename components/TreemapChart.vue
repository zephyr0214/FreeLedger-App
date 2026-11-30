<template>
  <view class="tm-root" :style="{ height: boxHeight + 'px' }">
    <view
      v-for="t in tiles"
      :key="t.key"
      class="tm-tile"
      :style="{
        left: t.x + 'px',
        top: t.y + 'px',
        width: t.w + 'px',
        height: t.h + 'px',
        backgroundColor: t.color
      }"
    >
      <text
        v-if="t.showName"
        class="tm-name"
        :style="{ color: t.textColor }"
      >{{ t.name }}</text>
      <text
        v-if="t.showPct"
        class="tm-pct"
        :style="{ color: t.textColor }"
      >{{ t.pctText }}</text>
    </view>
  </view>
</template>

<script>
import { ref, computed, onMounted, onUnmounted, nextTick, getCurrentInstance } from 'vue'
import { buildTreemapTiles } from '@/utils/treemap.js'

/**
 * 矩形树图组件（统计页「分类统计 / 账户统计」可切换）
 *
 * ★ 宽高自适应（用户要求）★
 *   不再用固定 300×180 的 SVG，而是先量出卡片内容区的**实际像素宽度**，
 *   高度按固定比例跟着宽度走（默认 1.5:1），再用绝对定位的 view 渲染。
 *   好处：
 *     · 手机上文字不会被整体缩放得看不清；
 *     · 平板 / 分屏下宽度变了，布局重新量一次即可；
 *     · 高度由宽度推出来，天然跟随容器宽度。
 *
 * ★ 为什么不在模板里算布局 ★
 *   切分算法在 utils/treemap.js（纯函数，可单测）；
 *   组件只负责「量尺寸 → 调纯函数 → 套样式」。
 */
export default {
  name: 'TreemapChart',
  props: {
    /** [{ name, amount, color }]，金额单位分 */
    items: { type: Array, default: () => [] },
    /** 合计金额（分）；缺省用 items 之和 */
    total: { type: Number, default: 0 },
    /** 宽高比（宽 / 高），默认 1.5:1 */
    ratio: { type: Number, default: 1.5 }
  },
  setup(props) {
    const instance = getCurrentInstance()

    /**
     * 卡片内容区宽度（px）。
     *
     * 首帧先用窗口宽度估算（630rpx / 750rpx ≈ 0.84），
     * 挂载后立刻用 boundingClientRect 量真实值覆盖 ——
     * 首帧不会因为宽度 0 而整块空白。
     */
    function estimateWidth() {
      let winWidth = 375
      try { winWidth = uni.getSystemInfoSync().windowWidth || 375 } catch (e) {}
      return Math.max(120, Math.round(winWidth * 0.84))
    }

    const boxWidth = ref(estimateWidth())
    const boxHeight = computed(() => Math.round(boxWidth.value / (props.ratio || 1.5)))

    const tiles = computed(() => buildTreemapTiles(props.items, {
      width: boxWidth.value,
      height: boxHeight.value,
      total: props.total
    }))

    /** 量卡片实际宽度；失败就保留估算值，不影响出图 */
    function measure() {
      try {
        const query = uni.createSelectorQuery().in(instance.proxy)
        query.select('.tm-root').boundingClientRect((r) => {
          if (r && r.width) boxWidth.value = Math.round(r.width)
        }).exec()
      } catch (e) {
        // 量不到（例如页面还没布局完）时用估算宽度兜底
      }
    }

    onMounted(() => {
      nextTick(measure)
      // 横竖屏切换 / 分屏时重新量一次；部分平台没有该 API，跳过即可
      try {
        if (typeof uni.onWindowResize === 'function') uni.onWindowResize(measure)
      } catch (e) {}
    })

    onUnmounted(() => {
      try {
        if (typeof uni.offWindowResize === 'function') uni.offWindowResize(measure)
      } catch (e) {}
    })

    return { boxHeight, tiles }
  }
}
</script>

<style scoped>
.tm-root {
  position: relative;
  width: 100%;
  overflow: hidden;
}

.tm-tile {
  position: absolute;
  box-sizing: border-box;
  padding: 6rpx;
  border-radius: 8rpx;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2rpx;
  overflow: hidden;
}

.tm-name,
.tm-pct {
  max-width: 100%;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.tm-name {
  font-size: 20rpx;
  font-weight: 500;
  line-height: 1.2;
}

.tm-pct {
  font-size: 18rpx;
  line-height: 1.2;
}
</style>
