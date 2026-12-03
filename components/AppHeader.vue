<template>
  <view class="app-header" :style="{ paddingTop: statusBarHeight + 'px' }">
    <view class="header-inner">
      <!-- 左侧：头像 -->
      <view class="header-left" @click="$emit('avatar-click')">
        <wd-avatar
          v-if="avatarUrl"
          :key="avatarUrl"
          :src="avatarUrl"
          size="56rpx"
          shape="round"
          bg-color="#F2F3F5"
        />
        <view v-else class="avatar-placeholder" :style="{ backgroundColor: primaryColor }">
          <text class="avatar-text">{{ avatarText }}</text>
        </view>
      </view>

      <!-- 中间：只保留问候语（日期 / 星期已删除，用户要求） -->
      <view class="header-center">
        <text class="greeting">{{ greeting }}</text>
      </view>

      <!-- 右侧：页面专属操作 -->
      <view class="header-right">
        <slot name="right" />
      </view>
    </view>
  </view>
</template>

<script>
import { computed } from 'vue'
import { useSettingStore } from '@/stores/setting.js'

export default {
  name: 'AppHeader',
  props: {
    /** 自定义问候语，默认按当前时段生成 */
    greetingText: { type: String, default: '' }
  },
  emits: ['avatar-click'],
  setup(props) {
    const settingStore = useSettingStore()

    const statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 20

    const greeting = computed(() => {
      if (props.greetingText) return props.greetingText
      const h = new Date().getHours()
      let base = '你好'
      if (h < 6) base = '夜深了'
      else if (h < 11) base = '早上好'
      else if (h < 14) base = '中午好'
      else if (h < 18) base = '下午好'
      else base = '晚上好'
      return `${base}，${settingStore.nickname}`
    })

    const avatarUrl = computed(() => settingStore.avatar)

    const avatarText = computed(() => {
      const name = settingStore.nickname || '记账人'
      return name.slice(0, 1)
    })

    const primaryColor = computed(() => settingStore.primaryColor)

    return { statusBarHeight, greeting, avatarUrl, avatarText, primaryColor }
  }
}
</script>

<style scoped>
.app-header {
  /* 全 App 的顶部环境光画在 .app-page 根背景上，头部透明才能透出来 */
  background-color: transparent;
  padding-left: 32rpx;
  padding-right: 32rpx;
  /* 父级是 flex column，固定头部不被压缩 */
  flex-shrink: 0;
}

.header-inner {
  display: flex;
  align-items: center;
  /*
   * ★ 高度 72rpx（用户要求继续压缩）★
   *   日期 / 星期那行删掉后，中间只剩问候语一行；
   *   头像同步缩到 56rpx，72 - 56 = 16，上下各 8rpx 留白。
   */
  height: 72rpx;
  gap: 16rpx;
}

.header-left {
  flex-shrink: 0;
}

.avatar-placeholder {
  width: 56rpx;
  height: 56rpx;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.avatar-text {
  color: #ffffff;
  font-size: 26rpx;
  font-weight: 600;
}

.header-center {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-width: 0;
}

.greeting {
  font-size: 30rpx;
  font-weight: 600;
  color: var(--app-text);
  line-height: 1.3;
}

.header-right {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 16rpx;
}
</style>
