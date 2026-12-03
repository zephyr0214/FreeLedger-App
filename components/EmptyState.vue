<template>
  <view class="empty-state" :class="{ compact }">
    <view class="empty-icon">
      <CategoryGlyph :icon="iconCode" :size="iconSize" :remote-size="60" />
    </view>
    <text class="empty-title">{{ title }}</text>
    <text v-if="desc" class="empty-desc">{{ desc }}</text>
    <wd-button
      v-if="actionText"
      size="small"
      plain
      type="primary"
      custom-class="empty-action"
      @click="$emit('action')"
    >
      {{ actionText }}
    </wd-button>
  </view>
</template>

<script>
import { computed } from 'vue'
import CategoryGlyph from '@/components/CategoryGlyph.vue'
import { categoryIconCode } from '@/utils/emoji.js'

/**
 * 把 emoji 字符转成 CategoryGlyph 需要的码点。
 *
 * ★ 为什么空态图标也要走 CategoryGlyph ★
 *   空态原本直接渲染 <text>{{ emoji }}</text>，系统永远画彩色 emoji，
 *   和用户在「主题外观 → 图标样式」里选的 Noto / Twemoji / OpenMoji /
 *   Fluent 完全不是一套；而且不参与图标缓存。
 *   现在统一交给 CategoryGlyph：按设置选样式、优先读本地缓存、
 *   断网时再回退系统 emoji。
 *
 * 空态传入的是字符（如 📅），这里转成 `1F4C5` 形式的码点；
 * 已经传了码点（少数调用方）则原样使用。
 */
function emojiToCode(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  if (/^[0-9A-F]+(?:-[0-9A-F]+)*$/i.test(raw)) return raw.toUpperCase()
  return [...raw]
    .map((ch) => ch.codePointAt(0).toString(16).toUpperCase())
    .join('-')
}

export default {
  name: 'EmptyState',
  components: { CategoryGlyph },
  props: {
    emoji: { type: String, default: '📒' },
    title: { type: String, default: '还没有记录' },
    desc: { type: String, default: '' },
    actionText: { type: String, default: '' },
    compact: { type: Boolean, default: false }
  },
  emits: ['action'],
  setup(props) {
    const iconCode = computed(() => categoryIconCode(emojiToCode(props.emoji), props.title))
    const iconSize = computed(() => (props.compact ? '40rpx' : '52rpx'))
    return { iconCode, iconSize }
  }
}
</script>

<style scoped>
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 80rpx 40rpx;
}

.empty-state.compact {
  padding: 40rpx 20rpx;
}

.empty-icon {
  width: 120rpx;
  height: 120rpx;
  border-radius: 50%;
  background-color: var(--app-card-2);
  border: 1rpx solid var(--app-line);
  box-shadow: inset 0 1rpx 0 var(--app-line);
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 24rpx;
}

.compact .empty-icon {
  width: 88rpx;
  height: 88rpx;
  margin-bottom: 16rpx;
}

.empty-title {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--app-text-2);
  margin-bottom: 8rpx;
}

.empty-desc {
  font-size: 24rpx;
  color: var(--app-text-3);
  text-align: center;
  line-height: 1.5;
  margin-bottom: 24rpx;
}

.empty-action {
  margin-top: 16rpx;
}
</style>
