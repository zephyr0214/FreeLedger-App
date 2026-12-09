/**
 * 分类 / 标签通用色板 —— 16 色 + 中文名
 *
 * ★ 为什么抽成共享文件 ★
 *   分类编辑弹层和标签编辑弹层要用同一套颜色、同一套顺序、
 *   同一套名称和同一套居中布局；各写一份迟早会漂移。
 *
 * ★ 这版为什么整体换色 ★
 *   旧色板里绿 / 蓝各有三四个近似色（草绿 / 收支绿 / 深绿、
 *   湖蓝 / 账本蓝 / 靛蓝），色块放在 2×8 网格里区分度不够，
 *   用户反馈「现在的区分度略低」。
 *   新色板按「红 → 橙 → 黄 → 绿 → 青 → 蓝 → 紫 → 粉 → 中性」拉开色相，
 *   每个颜色都提高一档饱和度；仍然保持两行各 8 个。
 *
 * ★ 自定义颜色 ★
 *   16 色之外，分类 / 标签编辑弹层还会在色板下方提供「自定义颜色」，
 *   复用主题外观的 ColorPickerSheet，不再限制只能选预设色。
 */

export const COLOR_PALETTE = [
  { value: '#E53935', name: '朱红' },
  { value: '#F4511E', name: '橘红' },
  { value: '#FB8C00', name: '橙黄' },
  { value: '#FFB300', name: '琥珀' },
  { value: '#FDD835', name: '明黄' },
  { value: '#C0CA33', name: '青柠' },
  { value: '#43A047', name: '草绿' },
  { value: '#00897B', name: '青碧' },
  { value: '#00ACC1', name: '湖蓝' },
  { value: '#1E88E5', name: '账本蓝' },
  { value: '#3949AB', name: '靛青' },
  { value: '#8E24AA', name: '紫罗兰' },
  { value: '#D81B60', name: '玫红' },
  { value: '#6D4C41', name: '棕色' },
  { value: '#546E7A', name: '蓝灰' },
  { value: '#9E9E9E', name: '中灰' }
]

/** 新分类 / 新标签的默认颜色（第一个） */
export const DEFAULT_COLOR = COLOR_PALETTE[0].value
