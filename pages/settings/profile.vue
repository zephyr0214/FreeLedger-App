<template>
  <view class="app-page" :class="settingStore.wotClass" :style="pageStyle">
    <!-- 复用导航头 -->
    <PageNav title="个人信息" @back="goBack">
      <template #right>
        <text class="nav-save" @click="onSave">保存</text>
      </template>
    </PageNav>

    <scroll-view class="page-scroll" scroll-y>
      <!-- 头像 -->
      <view class="avatar-section">
        <view class="avatar-wrap" @click="pickAvatar">
          <image v-if="form.avatar" :src="form.avatar" class="avatar-img" mode="aspectFill" />
          <view v-else class="avatar-empty" :style="{ backgroundColor: primaryColor }">
            <text class="avatar-letter">{{ form.nickname ? form.nickname.slice(0, 1) : '记' }}</text>
          </view>
          <view class="avatar-edit">
            <text class="avatar-edit-text">更换</text>
          </view>
        </view>
      </view>

      <view class="form-card">
        <view class="form-row">
          <text class="form-label">昵称</text>
          <input
            v-model="form.nickname"
            class="form-input"
            placeholder="给自己起个名字"
            placeholder-class="form-placeholder"
            :maxlength="12"
          />
        </view>

        <view class="form-row">
          <text class="form-label">个性签名</text>
          <input
            v-model="form.signature"
            class="form-input"
            placeholder="写一句话"
            placeholder-class="form-placeholder"
            :maxlength="30"
          />
        </view>
      </view>

      <!--
        数据概览 2 列 × 3 行
        ★ 从「我的」页的数据条和数据管理页顶部的统计栏合并而来 ★
          原来两处各有一半数字，同一份数据看两遍；
          现在统一放到个人信息页，每格「文字在左、数字在右」。
      -->
      <view class="stats-grid">
        <view v-for="s in statItems" :key="s.key" class="stat-cell">
          <text class="stat-label">{{ s.label }}</text>
          <text class="stat-value">{{ s.value }}</text>
        </view>
      </view>

      <!-- 年度热力图：按真实记账年份动态给范围，今年只画到今天 -->
      <YearHeatmap
        :year="heatYear"
        :day-data="heatData"
        :min-year="minYear"
        :max-year="maxYear"
        @year-change="onYearChange"
      />

      <view class="bottom-space" />
    </scroll-view>

    <!-- 全局弹窗宿主（组件库重绘的确认框） -->
    <AppDialog />

    <!-- 更新弹窗（全局提示：任何页面都能弹出，读同一份 store 状态） -->
    <UpdateDialog />
  </view>
</template>

<script>
import { ref, reactive, computed, onMounted } from 'vue'
import PageNav from '@/components/PageNav.vue'
import AppDialog from '@/components/AppDialog.vue'
import UpdateDialog from '@/components/UpdateDialog.vue'
import YearHeatmap from '@/components/YearHeatmap.vue'
import { useSettingStore } from '@/stores/setting.js'
import { alertDialog } from '@/utils/dialog.js'
import { queryOne } from '@/api/db/index.js'
import { getYearDailyTotals, getBookkeepingYearRange } from '@/api/transaction.js'

export default {
  components: { PageNav, AppDialog, UpdateDialog, YearHeatmap },
  setup() {
    const settingStore = useSettingStore()

    const form = reactive({
      nickname: '',
      signature: '',
      avatar: ''
    })

    const primaryColor = computed(() => settingStore.primaryColor)
    const pageStyle = computed(() => settingStore.cssVars)

    /* ---------------------------------------------------- 数据概览 */

    const stats = ref({
      txnCount: 0,
      accountCount: 0,
      dayCount: 0,
      tagCount: 0,
      categoryRootCount: 0,
      categoryChildCount: 0,
      cycleCount: 0
    })

    /**
     * 2 列 × 3 行的统计项
     *
     * ★ 顺序按用户指定 ★
     *   记账天数、总笔数 / 账户、标签 / 一级/二级分类、周期。
     * ★ 分类为什么要拆两级 ★
     *   用户要看「一级/二级分类」的数量，两段数字放在同一格里，
     *   标签写成「一级/二级分类」，值是「一级数 / 二级数」。
     */
    const statItems = computed(() => [
      { key: 'day', label: '记账天数', value: stats.value.dayCount },
      { key: 'txn', label: '总笔数', value: stats.value.txnCount },
      { key: 'account', label: '账户', value: stats.value.accountCount },
      { key: 'tag', label: '标签', value: stats.value.tagCount },
      {
        key: 'category',
        label: '一级/二级分类',
        value: `${stats.value.categoryRootCount} / ${stats.value.categoryChildCount}`
      },
      { key: 'cycle', label: '周期', value: stats.value.cycleCount }
    ])

    async function loadStats() {
      try {
        const [t, a, d, g, cr, cc, cy] = await Promise.all([
          queryOne('SELECT COUNT(*) AS c FROM txn WHERE deleted_at IS NULL'),
          queryOne('SELECT COUNT(*) AS c FROM account WHERE deleted_at IS NULL'),
          queryOne('SELECT COUNT(DISTINCT occurred_day) AS c FROM txn WHERE deleted_at IS NULL'),
          queryOne('SELECT COUNT(*) AS c FROM tag WHERE deleted_at IS NULL'),
          queryOne('SELECT COUNT(*) AS c FROM category WHERE deleted_at IS NULL AND parent_id IS NULL'),
          queryOne('SELECT COUNT(*) AS c FROM category WHERE deleted_at IS NULL AND parent_id IS NOT NULL'),
          queryOne('SELECT COUNT(*) AS c FROM cycle WHERE deleted_at IS NULL')
        ])
        stats.value = {
          txnCount: Number(t ? t.c : 0),
          accountCount: Number(a ? a.c : 0),
          dayCount: Number(d ? d.c : 0),
          tagCount: Number(g ? g.c : 0),
          categoryRootCount: Number(cr ? cr.c : 0),
          categoryChildCount: Number(cc ? cc.c : 0),
          cycleCount: Number(cy ? cy.c : 0)
        }
      } catch (e) {
        console.warn('[profile] stats failed', e)
      }
    }

    /* ---------------------------------------------------- 年度热力图 */

    const nowYear = new Date().getFullYear()
    const heatYear = ref(nowYear)
    const minYear = ref(nowYear)
    const maxYear = ref(nowYear)
    const heatData = ref({})

    async function loadHeat(year) {
      try {
        heatData.value = await getYearDailyTotals(String(year))
      } catch (e) {
        console.warn('[profile] heatmap failed', e)
        heatData.value = {}
      }
    }

    /**
     * 初始化年份范围
     *
     * ★ 动态范围（用户要求）★
     *   只允许在「最早一笔流水」到「今年」之间切换，
     *   没有流水的年份不给翻 —— 否则用户会翻到一片空白。
     */
    async function initHeatRange() {
      try {
        const range = await getBookkeepingYearRange()
        minYear.value = range.minYear
        maxYear.value = range.maxYear
        heatYear.value = range.maxYear
      } catch (e) {
        console.warn('[profile] year range failed', e)
      }
      await loadHeat(heatYear.value)
    }

    function onYearChange(y) {
      heatYear.value = y
      loadHeat(y)
    }


    function pickAvatar() {
      uni.chooseImage({
        count: 1,
        sizeType: ['compressed'],
        sourceType: ['album', 'camera'],
        success: (res) => {
          const path = res.tempFilePaths[0]
          // 持久化到 _doc，避免临时路径失效
          saveAvatarFile(path)
        }
      })
    }

    function saveAvatarFile(tempPath) {
      if (typeof plus === 'undefined') {
        form.avatar = tempPath
        return
      }
      plus.io.resolveLocalFileSystemURL(
        '_doc/',
        (root) => {
          root.getDirectory(
            'avatar',
            { create: true },
            (dir) => {
              const filename = `avatar_${Date.now()}.jpg`
              plus.io.resolveLocalFileSystemURL(tempPath, (srcEntry) => {
                srcEntry.copyTo(
                  dir,
                  filename,
                  (newEntry) => {
                    form.avatar = newEntry.fullPath
                  },
                  () => {
                    form.avatar = tempPath
                  }
                )
              })
            },
            () => { form.avatar = tempPath }
          )
        },
        () => { form.avatar = tempPath }
      )
    }

    async function onSave() {
      try {
        await settingStore.update({
          nickname: form.nickname.trim(),
          signature: form.signature.trim(),
          avatar: form.avatar
        })
        uni.showToast({ title: '已保存', icon: 'success' })
        setTimeout(() => uni.navigateBack(), 500)
      } catch (e) {
        await alertDialog({ title: '保存失败', content: e.message })
      }
    }

    function goBack() {
      uni.navigateBack()
    }

    onMounted(async () => {
      if (!settingStore.loaded) await settingStore.load()
      const s = settingStore.settings
      form.nickname = s.nickname || ''
      form.signature = s.signature || ''
      form.avatar = s.avatar || ''

      // 统计和热力图互不依赖，并行加载
      await Promise.all([loadStats(), initHeatRange()])
    })

    return {
      form, primaryColor, pageStyle,
      pickAvatar, onSave, goBack, settingStore,
      statItems, heatYear, minYear, maxYear, heatData, onYearChange
    }
  }
}
</script>

<style scoped>
.nav-save {
  font-size: 28rpx;
  color: var(--app-primary);
  font-weight: 500;
}

.page-scroll {
  padding: 0 32rpx;
}

.avatar-section {
  display: flex;
  justify-content: center;
  padding: 40rpx 0;
}

.avatar-wrap {
  position: relative;
}

.avatar-img,
.avatar-empty {
  width: 160rpx;
  height: 160rpx;
  border-radius: 50%;
  overflow: hidden;
}

.avatar-empty {
  display: flex;
  align-items: center;
  justify-content: center;
}

.avatar-letter {
  color: #ffffff;
  font-size: 64rpx;
  font-weight: 600;
}

.avatar-edit {
  position: absolute;
  bottom: 0;
  left: 50%;
  transform: translateX(-50%);
  background-color: rgba(0, 0, 0, 0.6);
  padding: 4rpx 16rpx;
  border-radius: 16rpx;
}

.avatar-edit-text {
  color: #ffffff;
  font-size: 20rpx;
}

.form-card {
  background-color: var(--app-card);
  border-radius: 20rpx;
  padding: 0 28rpx;
}

.form-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 96rpx;
  border-bottom: 1rpx solid var(--app-line);
  gap: 20rpx;
}

.form-row:last-child {
  border-bottom: none;
}

.form-label {
  font-size: 28rpx;
  color: var(--app-text);
  flex-shrink: 0;
}

.form-input {
  flex: 1;
  text-align: right;
  font-size: 28rpx;
  color: var(--app-text);
}

.form-placeholder {
  color: var(--app-text-3);
  font-size: 28rpx;
}

/*
 * 数据概览 2 列 × 3 行
 *
 * ★ 每格一行：文字在左、数字在右（用户要求）★
 *   2 列时每格约 300rpx，横排更省高度，6 项只占 3 行。
 *   gap 16rpx，两列各占一半减去半个 gap 才能正好排满一行；
 *   写死 50% 会让第二列换行。
 */
.stats-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 16rpx;
  margin-top: 24rpx;
}

.stat-cell {
  width: calc(50% - 8rpx);
  box-sizing: border-box;
  background-color: var(--app-card);
  border-radius: 20rpx;
  padding: 22rpx 24rpx;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 12rpx;
}

/* 文字左对齐 */
.stat-label {
  font-size: 23rpx;
  color: var(--app-text-2);
  flex-shrink: 0;
}

/* 数字靠右对齐；等宽数字保证多行上下对齐 */
.stat-value {
  font-size: 30rpx;
  font-weight: 600;
  color: var(--app-text);
  font-variant-numeric: tabular-nums;
  text-align: right;
}

</style>
