<template>
  <wd-popup
    v-model="visible"
    position="bottom"
    :z-index="zIndex"
    :safe-area-inset-bottom="true"
    custom-style="background-color: var(--app-card); border-radius: 28rpx 28rpx 0 0;"
  >
    <view class="picker">
      <view class="picker-head">
        <text class="picker-title">{{ title }}</text>
        <text class="picker-close" @click="close">关闭</text>
      </view>

      <view class="picker-body">
        <!-- 饱和度 / 明度区域：横向 = 饱和度，纵向 = 明度 -->
        <view
          class="cp-sv"
          :style="{ backgroundImage: svBackground }"
          @touchstart.stop.prevent="onSvStart"
          @touchmove.stop.prevent="onSvMove"
          @touchend.stop.prevent="onTouchEnd"
          @touchcancel.stop.prevent="onTouchEnd"
        >
          <view
            class="cp-sv-dot"
            :style="{
              left: `${sat * 100}%`,
              top: `${(1 - val) * 100}%`,
              backgroundColor: hex
            }"
          />
        </view>

        <!-- 色相条 -->
        <view
          class="cp-hue"
          :style="{ backgroundImage: hueBackground }"
          @touchstart.stop.prevent="onHueStart"
          @touchmove.stop.prevent="onHueMove"
          @touchend.stop.prevent="onTouchEnd"
          @touchcancel.stop.prevent="onTouchEnd"
        >
          <view class="cp-hue-dot" :style="{ left: `${(hue / 360) * 100}%`, backgroundColor: hex }" />
        </view>

        <view class="cp-footer">
          <view class="cp-preview">
            <view class="cp-preview-dot" :style="{ backgroundColor: hex }" />
            <text class="cp-hex">{{ hex }}</text>
          </view>
          <view class="cp-actions">
            <text class="cp-cancel" @click="close">取消</text>
            <text
              class="cp-confirm"
              :style="{ backgroundColor: hex, color: confirmTextColor }"
              @click="confirm"
            >使用</text>
          </view>
        </view>

        <text class="cp-hint">拖动色块和色相条选择颜色</text>
      </view>
    </view>
  </wd-popup>
</template>

<script>
/**
 * 自定义颜色选择器
 *
 * 只负责选色，不直接改设置：
 *   - 父组件用 v-model 控制打开
 *   - 点「使用」抛 picked(hex)，由父组件决定写哪个设置
 *
 * 选择器是 HSV 模型：
 *   - 左侧大方块：横轴饱和度、纵轴明度
 *   - 下方色相条：拖动改色相
 *   - 不用第三方组件，保持 App 体积与无 TS 约束
 */
import { getCurrentInstance, computed, ref, watch, nextTick, onUnmounted } from 'vue'
import { pushLayer } from '@/utils/layerStack.js'
import { normalizeHex, hexToHsv, hsvToHex, contrastText } from '@/utils/color.js'

export default {
  name: 'ColorPickerSheet',
  props: {
    modelValue: { type: Boolean, default: false },
    title: { type: String, default: '自定义颜色' },
    /** 打开时的初始色 */
    color: { type: String, default: '#1989FA' },
    zIndex: { type: Number, default: 130 }
  },
  emits: ['update:modelValue', 'picked'],
  setup(props, { emit }) {
    const instance = getCurrentInstance()
    const visible = computed({
      get: () => props.modelValue,
      set: (v) => emit('update:modelValue', v)
    })

    const hue = ref(0)
    const sat = ref(0)
    const val = ref(0)

    const hex = computed(() => hsvToHex(hue.value, sat.value, val.value))
    const confirmTextColor = computed(() => contrastText(hex.value))
    const svBackground = computed(() => {
      return `linear-gradient(to top, #000000, rgba(0,0,0,0)), ` +
        `linear-gradient(to right, #FFFFFF, hsl(${hue.value}, 100%, 50%))`
    })
    const hueBackground = computed(() => {
      return 'linear-gradient(to right, #FF0000 0%, #FFFF00 17%, #00FF00 33%, ' +
        '#00FFFF 50%, #0000FF 67%, #FF00FF 83%, #FF0000 100%)'
    })

    /** 当前元素的位置与尺寸；打开弹层后查询一次，拖动时直接用 */
    let svRect = null
    let hueRect = null
    let measureTimer = null

    function clamp(v, min, max) {
      return Math.max(min, Math.min(max, v))
    }

    function pointOf(e) {
      const t = e && e.touches && e.touches[0]
      if (!t) return null
      const x = t.clientX !== undefined ? t.clientX : t.pageX
      const y = t.clientY !== undefined ? t.clientY : t.pageY
      if (x === undefined || y === undefined) return null
      return { x, y }
    }

    function measureRects() {
      if (typeof uni === 'undefined' || !uni.createSelectorQuery) return
      const query = uni.createSelectorQuery().in(instance.proxy)
      query.select('.cp-sv').boundingClientRect()
      query.select('.cp-hue').boundingClientRect()
      query.exec((res) => {
        if (res && res[0]) svRect = res[0]
        if (res && res[1]) hueRect = res[1]
      })
    }

    function syncFromColor(value) {
      const color = normalizeHex(value) || '#1989FA'
      const hsv = hexToHsv(color)
      hue.value = hsv.h
      sat.value = hsv.s
      val.value = hsv.v
    }

    function setSv(point) {
      if (!svRect || !svRect.width || !svRect.height) return
      const x = clamp(point.x - svRect.left, 0, svRect.width)
      const y = clamp(point.y - svRect.top, 0, svRect.height)
      sat.value = x / svRect.width
      val.value = 1 - y / svRect.height
    }

    function setHue(point) {
      if (!hueRect || !hueRect.width) return
      const x = clamp(point.x - hueRect.left, 0, hueRect.width)
      hue.value = clamp((x / hueRect.width) * 360, 0, 359.99)
    }

    function onSvStart(e) {
      const p = pointOf(e)
      if (!p) return
      // 弹层动画期间量到的位置可能偏一点，按下时再量一次
      measureRects()
      setTimeout(() => setSv(p), 50)
    }

    function onSvMove(e) {
      const p = pointOf(e)
      if (!p) return
      if (!svRect) {
        measureRects()
        setTimeout(() => setSv(p), 30)
      } else {
        setSv(p)
      }
    }

    function onHueStart(e) {
      const p = pointOf(e)
      if (!p) return
      measureRects()
      setTimeout(() => setHue(p), 50)
    }

    function onHueMove(e) {
      const p = pointOf(e)
      if (!p) return
      if (!hueRect) {
        measureRects()
        setTimeout(() => setHue(p), 30)
      } else {
        setHue(p)
      }
    }

    function onTouchEnd() {
      // 只为了阻止触摸继续冒泡 / 触发页面滚动
    }

    function close() {
      visible.value = false
    }

    function confirm() {
      emit('picked', hex.value)
      visible.value = false
    }

    let unregisterLayer = null

    watch(
      () => props.modelValue,
      (open) => {
        if (open) {
          syncFromColor(props.color)
          if (!unregisterLayer) {
            unregisterLayer = pushLayer(() => { visible.value = false }, 'colorPickerSheet')
          }
          // wd-popup 的弹出动画结束后再量尺寸，否则拿到的是动画中的位置
          nextTick(() => {
            if (measureTimer) clearTimeout(measureTimer)
            measureTimer = setTimeout(() => measureRects(), 360)
          })
          return
        }
        if (measureTimer) {
          clearTimeout(measureTimer)
          measureTimer = null
        }
        if (unregisterLayer) {
          unregisterLayer()
          unregisterLayer = null
        }
      }
    )

    onUnmounted(() => {
      if (measureTimer) clearTimeout(measureTimer)
      if (unregisterLayer) unregisterLayer()
    })

    return {
      visible, hue, sat, val, hex, confirmTextColor, svBackground, hueBackground,
      onSvStart, onSvMove, onHueStart, onHueMove, onTouchEnd, close, confirm
    }
  }
}
</script>

<style scoped>
.picker {
  display: flex;
  flex-direction: column;
}

.picker-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 28rpx 32rpx 16rpx;
}

.picker-title {
  font-size: 30rpx;
  font-weight: 600;
  color: var(--app-text);
}

.picker-close {
  font-size: 26rpx;
  color: var(--app-text-3);
}

.picker-body {
  padding: 8rpx 32rpx 28rpx;
}

.cp-sv {
  position: relative;
  height: 360rpx;
  border-radius: 22rpx;
  overflow: hidden;
  touch-action: none;
}

.cp-sv-dot {
  position: absolute;
  width: 36rpx;
  height: 36rpx;
  border: 4rpx solid #FFFFFF;
  border-radius: 50%;
  transform: translate(-50%, -50%);
  box-shadow: 0 2rpx 8rpx rgba(0, 0, 0, 0.35);
  pointer-events: none;
}

.cp-hue {
  position: relative;
  height: 34rpx;
  margin-top: 24rpx;
  border-radius: 17rpx;
  touch-action: none;
}

.cp-hue-dot {
  position: absolute;
  top: 50%;
  width: 40rpx;
  height: 40rpx;
  border: 5rpx solid #FFFFFF;
  border-radius: 50%;
  transform: translate(-50%, -50%);
  box-shadow: 0 2rpx 8rpx rgba(0, 0, 0, 0.35);
  pointer-events: none;
}

.cp-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24rpx;
  margin-top: 28rpx;
}

.cp-preview {
  display: flex;
  align-items: center;
  gap: 14rpx;
  min-width: 0;
}

.cp-preview-dot {
  width: 52rpx;
  height: 52rpx;
  border-radius: 50%;
  box-shadow: 0 0 0 2rpx var(--app-line);
  flex-shrink: 0;
}

.cp-hex {
  font-size: 28rpx;
  color: var(--app-text);
  font-family: monospace;
}

.cp-actions {
  display: flex;
  align-items: center;
  gap: 20rpx;
  flex-shrink: 0;
}

.cp-cancel {
  font-size: 26rpx;
  color: var(--app-text-2);
}

.cp-confirm {
  min-width: 120rpx;
  padding: 16rpx 28rpx;
  border-radius: 16rpx;
  font-size: 26rpx;
  font-weight: 600;
  text-align: center;
}

.cp-hint {
  display: block;
  margin-top: 20rpx;
  font-size: 22rpx;
  color: var(--app-text-3);
}
</style>
