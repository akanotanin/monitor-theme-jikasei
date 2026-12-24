import { useState, type CSSProperties, type ComponentType, type ReactNode } from "react"
import { FOREVER } from "@/lib/format"

/**
 * 进度条只在读数**明显变化（≥3 个百分点）**时才走 500ms 过渡。
 *
 * 每 2 秒一帧推送，一页 30 张卡 × 4 条 = 120 条进度条：若每次 0.1% 的抖动都过渡 500ms，
 * 页面有 1/4 的时间在同时跑 120 条过渡（实测 1440 卡片可见、15s 窗口：主线程 2.98s / 布局
 * 227 次；关掉过渡只剩 0.50s / 7 次）。常规小抖动直接落位，只有真的明显变化（比如硬盘
 * 快满、月重置）才动一下 —— 观感不变，常态开销回到基线。
 *
 * 派生 state 在渲染期同步更新（React 的「随 prop 调整 state」写法）：比较必须和新的
 * transform 落在同一次提交里，过渡才会触发；放 effect 里就慢一拍、动画吃掉。
 */
export function useBarTransition(pct: number): boolean {
  const [prev, setPrev] = useState(pct)
  const [smooth, setSmooth] = useState(false)
  if (prev !== pct) {
    setPrev(pct)
    setSmooth(Math.abs(pct - prev) >= 3)
  }
  return smooth
}

type Props = {
  label: ReactNode
  pct: number | null
  foot: ReactNode
  empty?: ReactNode
  /** 详细档：表名前的图标（lucide 组件）。经典与延迟档不传，保持纯文字。 */
  icon?: ComponentType<{ className?: string; style?: CSSProperties }>
  /**
   * 简约档的读数窗：表名改用前景色（只有附加说明留在弱化灰里），进度条压到 4px、
   * 上下各留 6px，底注降到 11px。三处一起动才是那一档的观感——只把条调细、表名仍是灰的，
   * 整块看着像没对齐的旧版。经典 / 延迟 / 详细三档不传，保持原样。
   */
  plain?: boolean
}

/**
 * One metric: name and percentage on top, bar in the middle, raw numbers
 * underneath. Monochrome, since the length of the bar carries the message.
 *
 * 详细档也照旧：只是在表名前多一枚图标，颜色仍与其余两档同一套灰——图标随所在的
 * 弱化灰文字走 currentColor，不另上色。
 *
 * ★ 填色是**前景色的 70%**，不是纯前景色（2026-10-08 站长反馈「进度条有些突兀，尤其服务器多的
 * 时候」）：纯前景色与正文字色相同（亮 18.7:1 / 暗 12.6:1），那是卡片上最重的一笔，一页
 * 4×N 根条（30 台就是 120 根）排下来会把读数与标签都压住。70% 合成到卡片底之后实测
 * 亮 7.0:1 / 暗 6.7:1 —— 明显轻于正文，又远高于图形判读的下限（WCAG 非文本 3:1），
 * 低百分比的短条也还认得出来。判据在 tools/verify_card_styles.mjs（两档各两条）。
 */
export function Meter({ label, pct, foot, empty = "—", icon: Icon, plain = false }: Props) {
  // null means the metric has no ceiling to fill, so the bar stays empty rather
  // than reporting 0%. What replaces the percentage depends on the reason:
  // unknown for a node with no metrics, ∞ for a plan with no limit.
  // `NaN` 也要挡：Math.min/Math.max 只夹越界、不夹非数 —— `width: "NaN%"` 是非法声明，
  // 浏览器丢掉之后块仍是 auto，进度条会**画满**（读数还印成 "NaN%"）。读到坏值应当是空条 + 「—」。
  const valid = typeof pct === "number" && Number.isFinite(pct)
  const filled = valid ? Math.min(100, Math.max(0, pct)) : 0
  const smooth = useBarTransition(filled)
  // 「没有读数」（上线未上报 / 从未接入）与「没有上限」（流量 ∞）都走 pct=null：
  // 前者画虚点基轨 + 弱化「—」，后者仍是一条普通的空轨 + 加粗的 ∞（那是有效读数，不是缺数）。
  const missing = !valid && empty !== FOREVER
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className={`flex min-w-0 items-center gap-1.5 text-xs${plain ? "" : " text-muted-foreground"}`}>
          {Icon && <Icon className="size-3 shrink-0" />}
          <span className="truncate">{label}</span>
        </span>
        <span className={`tnum text-xs ${missing ? "font-normal text-muted-foreground" : "font-semibold"}`}>
          {/* ★先取整再判档（2026-11-21 三审）：原先判的是**未取整**的 filled，于是 9.96 走
              一位小数印成「10.0%」、10.04 走零位印成「10%」—— 同一个数值档两种写法，还多出
              一位没意义的有效数字。判据与显示值用同一个数。 */}
          {valid ? (() => { const r = Math.round(filled * 10) / 10; return `${r < 10 ? r.toFixed(1) : Math.round(r).toFixed(0)}%` })() : empty}
        </span>
      </div>
      <div
        data-empty={missing ? "1" : undefined}
        className={`w-full overflow-hidden rounded-full ${missing ? "track-empty" : "bg-muted"} ${plain ? "my-1.5 h-1" : "mt-1.5 h-1.5"}`}
      >
        {/* 填色用 transform: scaleX 而不是过渡 width：width 是布局属性，一页 120 根条每 2 秒
            随推送重排（实测 1440/15s 的 LayoutCount 227 vs 7、主线程 2.98s vs 0.50s）。
            scaleX 只走合成，--fill 留给人读的原始百分比（护栏 / 测试沿用）。 */}
        <div
          className={"h-full w-full origin-left rounded-full bg-foreground/70" + (smooth ? " transition-transform duration-500" : "")}
          style={{ "--fill": `${filled}%`, transform: `scaleX(${filled / 100})` } as CSSProperties}
        />
      </div>
      <div className={`tnum truncate text-muted-foreground ${plain ? "text-[11px]" : "mt-1.5 text-xs"}`}>{foot}</div>
    </div>
  )
}
