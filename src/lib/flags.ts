// 旗面本身的比例（宽 ÷ 高）：旗帜文件默认是 36×36 画布上 36×26 的旗面（4:3 卡位
// 正好用 object-cover 裁掉上下空白）；但 CH 瑞士 / VA 梵蒂冈是 26×26 的方旗、BE 比利时是
// 30×26 的窄旗、NP 尼泊尔是 20×26 的非矩形双三角旗——这四个文件的 viewBox 已裁到旗面
// 本身（public/flags/<CC>.svg）。方旗 / 窄旗 / 异形旗在卡片、地球地区列表里要按高度定宽
// （否则硬塞进 24×18 的框，object-cover 会在两侧露出一圈透明，缩成中间一小块）。
const FLAG_ASPECT: Record<string, number> = {
  CH: 26 / 26,
  VA: 26 / 26,
  BE: 30 / 26,
  NP: 20 / 26,
}
const DEFAULT_ASPECT = 24 / 18

/** 方旗 / 窄旗按高度算出来的宽度（px）；常规 4:3 旗返回 undefined，沿用组件默认宽（w-6 / 16px）。 */
export function flagWidth(code: string, height: number): number | undefined {
  const ratio = FLAG_ASPECT[code]
  if (ratio === undefined || Math.abs(ratio - DEFAULT_ASPECT) < 0.01) return undefined
  return Math.round(ratio * height * 100) / 100
}
