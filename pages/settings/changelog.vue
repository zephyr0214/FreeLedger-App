<template>
  <view class="app-page" :class="settingStore.wotClass" :style="pageStyle">
    <PageNav title="更新日志" @back="goBack">
      <template #right>
        <!--
          右上角「检查更新」

          ★ 用 HeaderAction 而不是普通文字链接 ★
            首页 / 账户页 / 统计页 / 我的页的右上角按钮都是这个组件
            （胶囊底 + 主题色文字 + 同一套圆角 padding）。
            这里必须复用同一份，视觉才和那四个页面完全一致 ——
            自己写 .nav-action 会变成另一种样式（用户明确要求统一）。

          ★ 为什么放在这一页 ★
            用户翻到更新日志，本来就是在关心「有没有新版本」——
            这一页是最自然的检查入口。
          检查逻辑与「我的 → 检查更新」完全一致（共用 stores/update.js），
          有新版本时弹出更新弹窗，没有就提示「已是最新」。
        -->
        <HeaderAction @action-click="onCheckUpdate">
          {{ updateStore.checking ? '检查中' : '检查更新' }}
        </HeaderAction>
      </template>
    </PageNav>

    <scroll-view class="page-scroll" scroll-y>
      <!--
        更新日志

        ★ 排版参考「关于」页 ★
          每个版本一张卡：
            版本号 + 日期（标题行）
            若干段落，每段一个小标题（新增 / 优化 / 修复 / 数据迁移）
            + 句子列表
          段落之间用和关于页一样的分隔方式，读起来是同一套语言。

        ★ 为什么句子里不用手写换行 ★
          uni-app 的 <text> 在编译期会把连续空白（含换行、缩进）
          压缩成单个空格，手写的换行渲染不出来。
          所以每条句子都是数组里的一个元素、用 v-for 逐条渲染。
          （关于页的隐私/安全/功能三段也是同样的处理，见那边的注释。）

        ★ 数据从哪来 ★
          全部在 utils/version.js 的 RELEASES 里，倒序（最新在最前）。
          这里只负责渲染，不写任何文案 ——
          改日志只改那一个文件，不用碰模板。
      -->
      <view
        v-for="(rel, ri) in releases"
        :key="rel.version"
        class="rel-card"
        :class="{ 'is-collapsed': !isExpanded(rel.version) }"
      >
        <!--
          版本头部：整行可点，右侧箭头负责展开 / 收起。
          ★ 默认只展开当前版本（第一条），历史版本全部收起 ★
            更新日志通常很长，用户进来主要看「这次更新了什么」；
            历史版本按需展开，页面不会一屏铺满旧文案。
        -->
        <view class="rel-head" @click="toggleRelease(rel.version)">
          <view class="rel-version-wrap">
            <text class="rel-version">v{{ rel.version }}</text>
            <!-- 最新一版加个标记，用户一眼知道这次更新了什么 -->
            <text v-if="ri === 0" class="rel-badge" :style="{ color: primaryColor, backgroundColor: primaryColor + '1A' }">当前</text>
          </view>
          <view class="rel-head-right">
            <text class="rel-date">{{ rel.date }}</text>
            <view class="rel-expand" :class="{ open: isExpanded(rel.version) }">
              <LineIcon name="chevronDown" :size="14" :color="iconInk" />
            </view>
          </view>
        </view>

        <view v-if="isExpanded(rel.version)" class="rel-body">
          <view
            v-for="(sec, si) in rel.sections"
            :key="si"
            class="rel-section"
          >
            <text class="rel-section-title">{{ sec.title }}</text>
            <view class="rel-items">
              <view
                v-for="(line, li) in sec.items"
                :key="li"
                class="rel-item"
              >
                <text class="rel-dot" :style="{ color: primaryColor }">·</text>
                <text class="rel-text">{{ line }}</text>
              </view>
            </view>
          </view>
        </view>
      </view>

      <view class="footer">
        <text class="footer-text">用心记录每一笔</text>
      </view>

      <view class="bottom-space" />
    </scroll-view>

    <!-- 全局弹窗宿主 -->
    <AppDialog />

    <!-- 更新弹窗（右上角「检查更新」触发） -->
    <UpdateDialog />
  </view>
</template>

<script>
import { computed, reactive } from 'vue'
import PageNav from '@/components/PageNav.vue'
import AppDialog from '@/components/AppDialog.vue'
import UpdateDialog from '@/components/UpdateDialog.vue'
import HeaderAction from '@/components/HeaderAction.vue'
import LineIcon from '@/components/LineIcon.vue'
import { useSettingStore } from '@/stores/setting.js'
import { useUpdateStore } from '@/stores/update.js'
import { RELEASES } from '@/utils/version.js'

export default {
  components: { PageNav, AppDialog, UpdateDialog, HeaderAction, LineIcon },
  setup() {
    const settingStore = useSettingStore()
    const updateStore = useUpdateStore()

    const primaryColor = computed(() => settingStore.primaryColor)
    const pageStyle = computed(() => settingStore.cssVars)
    /** LineIcon 用 data URI，颜色必须是真实色值，不能传 CSS 变量 */
    const iconInk = computed(() => (settingStore.isDark ? '#A1A1A6' : '#646566'))

    /** 更新日志（来自 utils/version.js，已按时间倒序） */
    const releases = RELEASES

    /**
     * 每个版本的展开状态。
     *
     * ★ 默认只展开当前版本 ★
     *   第一条就是最新版（RELEASES 已倒序）；
     *   其余历史版本全部收起，避免一进页面就被旧文案淹没。
     */
    const expandedMap = reactive({})
    releases.forEach((rel, i) => {
      expandedMap[rel.version] = i === 0
    })

    function isExpanded(version) {
      return expandedMap[version] === true
    }

    function toggleRelease(version) {
      expandedMap[version] = !expandedMap[version]
    }

    /** 右上角：检查更新（手动，无新版/失败都有提示） */
    function onCheckUpdate() {
      updateStore.checkForUpdate(false)
    }

    function goBack() {
      uni.navigateBack()
    }

    return {
      settingStore, updateStore, primaryColor, pageStyle, iconInk,
      releases, isExpanded, toggleRelease, onCheckUpdate, goBack
    }
  }
}
</script>

<style scoped>
.page-scroll {
  padding: 0 32rpx;
}

/*
 * 每个版本一张卡。
 *
 * ★ 卡片间距 24rpx ★
 *   比「关于」页的 section 间距（32rpx）略小：
 *   更新日志是一串结构相同的卡片，间距过大会显得零散；
 *   同一版本内部的段落才用大一点的间距分组。
 */
.rel-card {
  background-color: var(--app-card);
  border-radius: 20rpx;
  padding: 28rpx;
  margin-top: 24rpx;
}

.rel-card:first-child {
  margin-top: 16rpx;
}

/* 版本号 + 日期 + 展开箭头 */
.rel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 18rpx;
  border-bottom: 1rpx solid var(--app-line);
  gap: 16rpx;
  -webkit-tap-highlight-color: transparent;
}

/* 收起的版本只留标题行，不再画一条多余的分隔线 */
.rel-card.is-collapsed .rel-head {
  padding-bottom: 0;
  border-bottom: none;
}

.rel-head-right {
  display: flex;
  align-items: center;
  gap: 14rpx;
  flex-shrink: 0;
}

/* 展开箭头：小圆底 + 旋转；收起时朝下，展开时朝上 */
.rel-expand {
  width: 40rpx;
  height: 40rpx;
  border-radius: 50%;
  background-color: var(--app-card-2);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: transform 0.2s ease;
}

.rel-expand.open {
  transform: rotate(180deg);
}

.rel-version-wrap {
  display: flex;
  align-items: center;
  gap: 12rpx;
}

.rel-version {
  font-size: 32rpx;
  font-weight: 600;
  color: var(--app-text);
}

/*
 * 「当前」标记
 *
 * 底色用主题色 + 13% 透明度（内联注入，跟主题走），
 * 文字用主题色本身 —— 和「分类管理」页的固定分类标记同一套做法。
 */
.rel-badge {
  font-size: 18rpx;
  padding: 2rpx 10rpx;
  border-radius: 8rpx;
  line-height: 1.5;
}

.rel-date {
  font-size: 22rpx;
  color: var(--app-text-3);
}

/* 段落 */
.rel-section {
  margin-top: 24rpx;
}

.rel-section-title {
  display: block;
  font-size: 26rpx;
  font-weight: 600;
  color: var(--app-text);
  margin-bottom: 12rpx;
}

.rel-items {
  display: flex;
  flex-direction: column;
  gap: 10rpx;
}

/*
 * 列表项：圆点 + 正文
 *
 * ★ flex 布局而不是 text-indent ★
 *   圆点用独立的 <text>，正文换行时会自动对齐到正文起点，
 *   不会顶到圆点下面（和「关于」页的有序列表同一个思路）。
 */
.rel-item {
  display: flex;
  align-items: flex-start;
  gap: 10rpx;
}

.rel-dot {
  font-size: 26rpx;
  line-height: 1.7;
  flex-shrink: 0;
  font-weight: 600;
}

.rel-text {
  flex: 1;
  font-size: 26rpx;
  color: var(--app-text-2);
  line-height: 1.7;
}

.footer {
  text-align: center;
  padding: 60rpx 0 20rpx;
}

.footer-text {
  font-size: 22rpx;
  color: var(--app-text-3);
}
</style>
