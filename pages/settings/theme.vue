<template>
  <view class="app-page" :class="settingStore.wotClass" :style="pageStyle">
    <PageNav title="主题外观" @back="goBack" />

    <scroll-view class="page-scroll" scroll-y>
      <!-- 深浅模式：下拉选择 -->
      <view class="section">
        <text class="section-title">深浅模式</text>
        <view class="select-row" @click="showModeSheet = true">
          <view class="select-left">
            <LineIcon :name="currentMode.icon" :size="20" :color="primaryColor" />
            <view class="select-texts">
              <text class="select-name">{{ currentMode.name }}</text>
              <text class="select-desc">{{ currentMode.desc }}</text>
            </view>
          </view>
          <text class="select-arrow">›</text>
        </view>
      </view>

      <!-- 主题色 -->
      <view class="section">
        <text class="section-title">主题色</text>
        <view class="preset-grid">
          <view
            v-for="p in presets"
            :key="p.key"
            class="preset-cell"
            @click="setPreset(p.key)"
          >
            <view
              class="preset-swatch"
              :class="{ active: themePreset === p.key }"
              :style="{ backgroundColor: p.primary }"
            >
              <text v-if="themePreset === p.key" class="preset-check">✓</text>
            </view>
            <text
              class="preset-name"
              :style="{ color: themePreset === p.key ? 'var(--app-text)' : 'var(--app-text-3)' }"
            >{{ p.name }}</text>
          </view>
        </view>

        <!-- 自定义颜色：放在八套预设下方，点击打开 HSV 选择器 -->
        <view
          class="custom-color-row"
          :class="{ active: isCustomTheme }"
          @click="openCustomPicker"
        >
          <view class="custom-color-left">
            <view class="custom-color-dot" :style="{ backgroundColor: customColor }" />
            <view class="select-texts">
              <view class="custom-color-title">
                <text class="select-name">{{ isCustomTheme ? customColor : '自定义颜色' }}</text>
                <text v-if="isCustomTheme" class="using-tag">正在使用</text>
              </view>
              <text class="select-desc">{{ customColorDesc }}</text>
            </view>
          </view>
          <text class="select-arrow">›</text>
        </view>
      </view>

      <view class="section">
        <text class="section-title">图标配置</text>
        <view class="card txn-setting-card">
          <!-- 当前预览标题 + 大小/背景摘要：预览在最上方，摘要在标题右下角 -->
          <view class="txn-preview-head">
            <text class="txn-preview-title">当前预览</text>
            <text class="txn-preview-meta">{{ txnPreviewDesc }}</text>
          </view>

          <!-- 五种分类图标同一行预览，直接复用流水图标组件 -->
          <view class="txn-preview-row">
            <TxnIcon
              v-for="p in previewIcons"
              :key="p.code"
              :icon="p.code"
              :color="p.color"
            />
          </view>

          <!-- 图标样式：放在预览和大小调整之间 -->
          <view class="style-inline" @click="showStyleSheet = true">
            <view class="style-inline-left">
              <!-- 当前样式预览走 CategoryGlyph，与实际图标完全一致 -->
              <CategoryGlyph
                icon="1F35C"
                size="44rpx"
                :remote-size="60"
                :loading-fallback="false"
              />
              <view class="select-texts">
                <text class="select-name">图标样式</text>
                <text class="select-desc">{{ currentStyle.name }} {{ currentStyle.desc }}</text>
              </view>
            </view>
            <text class="select-arrow">›</text>
          </view>

          <!-- 图标大小：标题放在滑块上方，和「背景形状」保持一致 -->
          <view class="setting-subhead">
            <text class="setting-row-name">图标大小</text>
            <text class="setting-row-desc">{{ txnSizeLabel }}</text>
          </view>

          <view class="size-slider">
            <!-- 用 uni-app 原生 slider，避免引入额外 TS 组件 -->
            <slider
              :value="txnSizeIndex"
              :min="0"
              :max="4"
              :step="1"
              :active-color="primaryColor"
              :background-color="sliderInactiveColor"
              :block-color="sliderBlockColor"
              :block-size="20"
              @changing="onSizeMove"
              @change="onSizeEnd"
            />
          </view>

          <view class="size-labels">
            <text
              v-for="(s, i) in txnIconSizes"
              :key="s.key"
              class="size-label"
              :class="{ active: txnSizeIndex === i }"
              @click="setTxnSize(i)"
            >{{ s.name }}</text>
          </view>

          <view class="setting-row">
            <view class="setting-row-text">
              <text class="setting-row-name">分类背景色</text>
              <text class="setting-row-desc">流水左侧图标显示浅色方底</text>
            </view>
            <switch
              :checked="settingStore.txnIconShowBg"
              :color="primaryColor"
              @change="onTxnBgChange"
            />
          </view>

          <view v-if="settingStore.txnIconShowBg" class="shape-settings">
            <view class="setting-divider" />

            <view class="setting-subhead">
              <text class="setting-row-name">背景形状</text>
              <text class="setting-row-desc">{{ txnBgRoundName }}</text>
            </view>

            <view class="size-slider">
              <slider
                :value="txnBgRoundIndex"
                :min="0"
                :max="4"
                :step="1"
                :active-color="primaryColor"
                :background-color="sliderInactiveColor"
                :block-color="sliderBlockColor"
                :block-size="20"
                @changing="onRoundMove"
                @change="onRoundEnd"
              />
            </view>

            <view class="size-labels size-labels--last">
              <text
                v-for="(r, i) in txnIconRounds"
                :key="r.key"
                class="size-label"
                :class="{ active: txnBgRoundIndex === i }"
                @click="setTxnRound(i)"
              >{{ r.name }}</text>
            </view>
          </view>
        </view>
      </view>

      <view class="bottom-space" />
    </scroll-view>

    <!-- 深浅模式 / 图标样式：与账户选择面板同款底部单选弹层 -->
    <OptionPickerSheet
      v-model="showModeSheet"
      title="深浅模式"
      :options="modeOptions"
      :selected-key="themeMode"
      @picked="onModePicked"
    />
    <OptionPickerSheet
      v-model="showStyleSheet"
      title="图标样式"
      :options="emojiStyleOptions"
      :selected-key="settingStore.emojiStyle"
      @picked="onStylePicked"
    />
    <ColorPickerSheet
      v-model="showColorPicker"
      title="自定义主题色"
      :color="customColor"
      @picked="onCustomColorPicked"
    />

    <!-- 更新弹窗（全局提示：任何页面都能弹出，读同一份 store 状态） -->
    <UpdateDialog />
  </view>
</template>

<script>
import { ref, computed, watch } from 'vue'
import { onBackPress } from '@dcloudio/uni-app'
import PageNav from '@/components/PageNav.vue'
import LineIcon from '@/components/LineIcon.vue'
import CategoryGlyph from '@/components/CategoryGlyph.vue'
import TxnIcon from '@/components/TxnIcon.vue'
import OptionPickerSheet from '@/components/OptionPickerSheet.vue'
import ColorPickerSheet from '@/components/ColorPickerSheet.vue'
import UpdateDialog from '@/components/UpdateDialog.vue'
import { useSettingStore } from '@/stores/setting.js'
import { THEME_PRESETS, THEME_MODE, CUSTOM_THEME_KEY } from '@/utils/theme.js'
import { EMOJI_STYLES, emojiImageSrc } from '@/utils/emoji.js'
import { cachedIconPath } from '@/utils/iconCache.js'
import { TXN_ICON_SIZES, TXN_ICON_ROUNDS, txnIconSizeIndex } from '@/utils/txnIcon.js'
import { handleBackPress } from '@/utils/layerStack.js'

export default {
  components: { PageNav, LineIcon, CategoryGlyph, TxnIcon, OptionPickerSheet, ColorPickerSheet, UpdateDialog },
  setup() {
    const settingStore = useSettingStore()

    const presets = THEME_PRESETS

    /**
     * 深浅模式的三种选项
     *
     * ★ 用线性图标，不用 emoji ★
     *   emoji 是彩色位图，各系统长得完全不一样，
     *   也没法跟随主题色。改成 utils/lineIcons.js 里的描边图标：
     *     auto —— 半亮半暗的圆（跟随系统）
     *     sun  —— 太阳（浅色）
     *     moon —— 月亮（深色）
     */
    const modes = [
      { key: THEME_MODE.SYSTEM, icon: 'auto', name: '跟随系统', desc: '随手机深浅色自动切换' },
      { key: THEME_MODE.LIGHT, icon: 'sun', name: '浅色', desc: '始终使用浅色主题' },
      { key: THEME_MODE.DARK, icon: 'moon', name: '深色', desc: '始终使用深色主题' }
    ]

    const themeMode = computed(() => settingStore.settings.themeMode)
    const themePreset = computed(() => settingStore.settings.themePreset)
    const primaryColor = computed(() => settingStore.primaryColor)
    const pageStyle = computed(() => settingStore.cssVars)

    /* ------------------------------------------------ 下拉选择 */

    const showModeSheet = ref(false)
    const showStyleSheet = ref(false)
    const showColorPicker = ref(false)

    const isCustomTheme = computed(() => themePreset.value === CUSTOM_THEME_KEY)
    const customColor = computed(() => settingStore.settings.themeCustomColor || '#1989FA')
    const customColorDesc = computed(() =>
      isCustomTheme.value ? '自定义颜色' : '选择任意颜色作为主题色'
    )

    function openCustomPicker() {
      showColorPicker.value = true
    }

    async function onCustomColorPicked(color) {
      const ok = await settingStore.setCustomThemeColor(color)
      if (ok) uni.showToast({ title: '已应用自定义颜色', icon: 'none' })
    }

    const modeOptions = computed(() =>
      modes.map((m) => ({ key: m.key, label: m.name, desc: m.desc, icon: m.icon }))
    )

    const currentMode = computed(() => {
      const m = modes.find((x) => x.key === themeMode.value)
      return m || modes[0]
    })

    function onModePicked(opt) {
      if (opt && opt.key) setMode(opt.key)
    }

    /* ------------------------------------------------ 图标样式 */

    const emojiStyles = EMOJI_STYLES

    const currentStyle = computed(() => {
      const s = emojiStyles.find((x) => x.key === settingStore.emojiStyle)
      return s || emojiStyles[0]
    })

    const emojiStyleOptions = computed(() =>
      emojiStyles.map((s) => ({
        key: s.key,
        label: s.name,
        desc: s.desc,
        image: emojiPreview(s.key)
      }))
    )

    /** 样式选择行里的预览图（60 档缩略图） */
    function emojiPreview(styleKey) {
      return cachedIconPath('1F35C', styleKey) || emojiImageSrc('1F35C', 60, styleKey)
    }

    function onStylePicked(opt) {
      if (opt && opt.key) settingStore.setEmojiStyle(opt.key)
    }

    /* ------------------------------------------------ 交易流水图标 */

    const txnIconSizes = TXN_ICON_SIZES
    const txnSizeIndex = ref(txnIconSizeIndex(settingStore.txnIconSize))

    // 如果别处改了尺寸（例如备份导入），滑块跟着同步
    watch(() => settingStore.txnIconSize, () => {
      txnSizeIndex.value = txnIconSizeIndex(settingStore.txnIconSize)
    })

    const txnSizeLabel = computed(() => {
      const s = TXN_ICON_SIZES[txnSizeIndex.value] || TXN_ICON_SIZES[3]
      return s.name
    })

    /** 图标配置顶部的五个真实预览：面条 / 芒果 / 迎面公交 / 礼物 / 钱袋 */
    const previewIcons = [
      { code: '1F35C', color: '#FF976A' },
      { code: '1F96D', color: '#FFD60A' },
      { code: '1F68D', color: '#1989FA' },
      { code: '1F381', color: '#FF6B9D' },
      { code: '1F4B0', color: '#07C160' }
    ]

    /* ------------------------------------------------ 背景形状 */

    const txnIconRounds = TXN_ICON_ROUNDS
    const txnBgRoundIndex = ref(settingStore.txnIconBgRound)

    watch(() => settingStore.txnIconBgRound, (v) => {
      txnBgRoundIndex.value = v
    })

    const txnBgRoundName = computed(() => {
      const r = TXN_ICON_ROUNDS[txnBgRoundIndex.value] || TXN_ICON_ROUNDS[2]
      return r.name
    })

    /** 预览下方的说明：背景关闭时不再显示形状名 */
    const txnPreviewDesc = computed(() => {
      if (!settingStore.txnIconShowBg) return `${txnSizeLabel.value} · 无背景`
      return `${txnSizeLabel.value} · ${txnBgRoundName.value}`
    })

    /** 原生 slider 的未激活轨道色（深浅模式各一个） */
    const sliderInactiveColor = computed(() => (settingStore.isDark ? '#2E2E31' : '#EBEDF0'))

    /**
     * slider 圆点颜色
     *
     * ★ 深色模式不能留默认白 ★
     *   原生 slider 默认圆点是白色；在深色背景上虽然亮，但和浅色轨道叠在
     *   一起时边缘发糊（用户反馈「圆圈完全不显眼」）。
     *   深色模式改用中性灰 #8E8E93：比轨道亮一档、比纯白柔和，
     *   手指位置一眼能看清。
     */
    const sliderBlockColor = computed(() => (settingStore.isDark ? '#8E8E93' : '#FFFFFF'))

    /** uni-app 原生 slider / switch 的事件值都在 e.detail.value 里 */
    function eventValue(e) {
      if (e && e.detail && e.detail.value !== undefined) return Number(e.detail.value)
      return Number(e && e.value)
    }

    function onSizeMove(e) {
      const v = eventValue(e)
      if (Number.isFinite(v)) txnSizeIndex.value = Math.max(0, Math.min(4, Math.round(v)))
    }

    function onSizeEnd(e) {
      onSizeMove(e)
      const s = TXN_ICON_SIZES[txnSizeIndex.value] || TXN_ICON_SIZES[3]
      settingStore.setTxnIconSize(s.key)
    }

    function setTxnSize(index) {
      const i = Math.max(0, Math.min(4, Number(index) || 0))
      txnSizeIndex.value = i
      settingStore.setTxnIconSize(TXN_ICON_SIZES[i].key)
    }

    function onTxnBgChange(e) {
      const v = e && e.detail ? e.detail.value : (e && e.value)
      settingStore.setTxnIconShowBg(!!v)
    }

    function onRoundMove(e) {
      const v = eventValue(e)
      if (Number.isFinite(v)) txnBgRoundIndex.value = Math.max(0, Math.min(4, Math.round(v)))
    }

    function onRoundEnd(e) {
      onRoundMove(e)
      settingStore.setTxnIconBgRound(txnBgRoundIndex.value)
    }

    function setTxnRound(index) {
      const i = Math.max(0, Math.min(4, Number(index) || 0))
      txnBgRoundIndex.value = i
      settingStore.setTxnIconBgRound(i)
    }

    async function setMode(key) {
      await settingStore.setThemeMode(key)
      uni.showToast({ title: '已切换', icon: 'none' })
    }

    async function setPreset(key) {
      await settingStore.setThemePreset(key)
    }

    /**
     * 侧滑返回 / 物理返回键：两个 OptionPickerSheet 都登记在弹层栈里，
     * 这里必须接住返回事件，否则会直接退出页面、弹层还留在栈里。
     */
    onBackPress(() => handleBackPress())

    function goBack() {
      uni.navigateBack()
    }

    return {
      presets, themeMode, themePreset, isCustomTheme, customColor, customColorDesc,
      showModeSheet, showStyleSheet, showColorPicker, modeOptions, currentMode, onModePicked,
      openCustomPicker, onCustomColorPicked,
      emojiStyles, emojiStyleOptions, currentStyle, onStylePicked, emojiPreview,
      txnIconSizes, txnSizeIndex, txnSizeLabel, previewIcons, txnPreviewDesc, sliderInactiveColor, sliderBlockColor,
      txnIconRounds, txnBgRoundIndex, txnBgRoundName,
      onSizeMove, onSizeEnd, setTxnSize, onTxnBgChange,
      onRoundMove, onRoundEnd, setTxnRound,
      primaryColor, pageStyle,
      setMode, setPreset, goBack, settingStore
    }
  }
}
</script>

<style scoped>
.page-scroll {
  padding: 0 32rpx;
}

.section {
  margin-top: 32rpx;
}

.section-title {
  font-size: 24rpx;
  color: var(--app-text-3);
  padding-left: 8rpx;
  display: block;
  margin-bottom: 12rpx;
}

/* 模式 */
/* 下拉选择行 */
.select-row {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20rpx;
  padding: 24rpx 28rpx;
  background-color: var(--app-card);
  border: 1rpx solid var(--app-line);
  border-radius: 20rpx;
  /* 与全局卡片材质同一套阴影 */
  box-shadow:
    0 18rpx 44rpx -36rpx rgba(15, 23, 42, 0.35),
    inset 0 1rpx 0 var(--app-line);
}

.select-left {
  display: flex;
  align-items: center;
  gap: 20rpx;
  min-width: 0;
}

.select-texts {
  display: flex;
  flex-direction: column;
  gap: 4rpx;
  min-width: 0;
}

.select-name {
  font-size: 28rpx;
  color: var(--app-text);
}

.select-desc {
  font-size: 22rpx;
  color: var(--app-text-3);
}

.select-arrow {
  font-size: 32rpx;
  color: var(--app-text-3);
  flex-shrink: 0;
}

/* 图标配置卡片里的样式行（预览下方、大小滑块上方） */
.style-inline {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20rpx;
  padding: 20rpx 0;
  border-top: 1rpx solid var(--app-line);
  border-bottom: 1rpx solid var(--app-line);
  margin-bottom: 18rpx;
}

.style-inline-left {
  display: flex;
  align-items: center;
  gap: 16rpx;
  min-width: 0;
}

/* 交易流水图标设置 */
.txn-setting-card {
  background-color: var(--app-card);
  border-radius: 20rpx;
  padding: 24rpx 28rpx;
}

/* 当前预览标题 + 大小/背景摘要 */
.txn-preview-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20rpx;
  margin-bottom: 18rpx;
}

.txn-preview-title {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--app-text);
}

.txn-preview-meta {
  font-size: 22rpx;
  color: var(--app-text-3);
  text-align: right;
}

/* 五种分类图标同一行预览 */
.txn-preview-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
  margin-bottom: 20rpx;
}

.size-slider {
  padding: 0 8rpx;
}

.size-labels {
  display: flex;
  justify-content: space-between;
  padding: 8rpx 4rpx 20rpx;
  border-bottom: 1rpx solid var(--app-line);
}

.size-labels--last {
  border-bottom: none;
  padding-bottom: 0;
}

.setting-divider {
  height: 1rpx;
  background-color: var(--app-line);
  margin-top: 22rpx;
}

.setting-subhead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20rpx 0 4rpx;
}

.size-label {
  font-size: 20rpx;
  color: var(--app-text-3);
}

.size-label.active {
  color: var(--app-primary);
  font-weight: 600;
}

.setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20rpx;
  padding-top: 22rpx;
}

.setting-row-text {
  display: flex;
  flex-direction: column;
  gap: 4rpx;
}

.setting-row-name {
  font-size: 28rpx;
  color: var(--app-text);
}

.setting-row-desc {
  font-size: 22rpx;
  color: var(--app-text-3);
}

/* 预设色 */
.preset-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 24rpx;
  background-color: var(--app-card);
  border-radius: 20rpx;
  padding: 28rpx;
}

.preset-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10rpx;
  /* 10 套主题色按 2×5 排；4 个横向间距共 96rpx */
  width: calc((100% - 96rpx) / 5);
}

.preset-swatch {
  width: 88rpx;
  height: 88rpx;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.preset-swatch.active {
  outline: 4rpx solid var(--app-text);
  outline-offset: 4rpx;
}

.preset-check {
  color: #ffffff;
  font-size: 36rpx;
  font-weight: 600;
}

.preset-name {
  font-size: 22rpx;
}

/* 自定义颜色：八套预设下方单独一行 */
.custom-color-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20rpx;
  margin-top: 16rpx;
  padding: 22rpx 28rpx;
  background-color: var(--app-card);
  border-radius: 20rpx;
  box-shadow:
    0 18rpx 44rpx -36rpx rgba(15, 23, 42, 0.35),
    inset 0 1rpx 0 var(--app-line);
}

/* 深浅模式保留卡片描边；自定义颜色只要阴影，不要描边 */
body .app-page.wot-theme-dark .select-row {
  border-color: rgba(255, 255, 255, 0.07);
  box-shadow:
    0 18rpx 44rpx -36rpx rgba(0, 0, 0, 0.85),
    inset 0 1rpx 0 rgba(255, 255, 255, 0.05);
}

body .app-page.wot-theme-dark .custom-color-row {
  box-shadow:
    0 18rpx 44rpx -36rpx rgba(0, 0, 0, 0.85),
    inset 0 1rpx 0 rgba(255, 255, 255, 0.05);
}

.custom-color-left {
  display: flex;
  align-items: center;
  gap: 20rpx;
  min-width: 0;
}

.custom-color-dot {
  width: 64rpx;
  height: 64rpx;
  border-radius: 50%;
  box-shadow: 0 0 0 2rpx var(--app-line);
  flex-shrink: 0;
}

.custom-color-title {
  display: flex;
  align-items: center;
  gap: 12rpx;
  min-width: 0;
}

.using-tag {
  flex-shrink: 0;
  padding: 3rpx 10rpx;
  border-radius: 999rpx;
  background-color: var(--app-primary-light);
  color: var(--app-primary);
  font-size: 18rpx;
  line-height: 1.4;
}

</style>
