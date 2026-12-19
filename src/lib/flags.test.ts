// 方旗 / 窄旗的卡位宽度（旗面宽高比表）：CH / VA 是 26×26 方旗（18×18），BE 是 30×26（≈20.77×18）；
// 常规 4:3 旗与异形旗 NP 返回 undefined，沿用 24×18 的默认框。
// 跑法同其它几个：`npm test`（Node 自己剥类型，不需要 runner）。没有任何东西 import 它，不进 bundle。
import { flagWidth } from "./flags.ts"

let failed = 0
function eq(got: unknown, want: unknown, what: string) {
  const [a, b] = [JSON.stringify(got), JSON.stringify(want)]
  if (a !== b) {
    failed++
    console.error(`✗ ${what}\n    得到 ${a}\n    期望 ${b}`)
  }
}

// 卡片：高 18；地球地区行：高 12
eq(flagWidth("CH", 18), 18, "CH 瑞士：方旗 → 18×18，不再塞进 24×18 的框里露透明")
eq(flagWidth("VA", 18), 18, "VA 梵蒂冈：方旗 → 18×18")
eq(flagWidth("BE", 18), 20.77, "BE 比利时：30×26 窄旗 → 20.77×18")
eq(flagWidth("NP", 18), 13.85, "NP 尼泊尔：20×26 异形旗按外接框 → 13.85×18")
eq(flagWidth("CH", 12), 12, "地区行 CH：12×12")
eq(flagWidth("BE", 12), 13.85, "地区行 BE：13.85×12")
eq(flagWidth("NP", 12), 9.23, "地区行 NP：9.23×12")
for (const code of ["JP", "DE", "US", "HK", "SG", "XA"]) {
  eq(flagWidth(code, 18), undefined, `${code}：常规旗 / 未知码沿用默认 24×18 框`)
}

if (failed) {
  console.error(`flags: ${failed} 条失败`)
  process.exit(1)
}
console.log("flags: 全部通过")
