import { useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"

import { ChartTooltip } from "@/components/ChartTooltip"
import { clockFor, innerTicks, niceScale, quarters, timeTicks, zoomSpan } from "@/lib/format"

/**
 * 零依赖的时间序列图：替掉 recharts（它给详情页背了 384KB 原始 / 110KB gzip 的包，
 * 而这里要画的只是「坐标轴 + 网格 + 几条折线/面积 + 一枚悬停 tooltip」）。
 *
 * 口径与原来那套**逐项对齐**，不是重新设计：
 *   · Y 轴从 0 起、刻度就是 `quarters(top)`（top 由 `axisTop` 定，所以四格是整数）；
 *   · X 轴是**真时间轴**（`timeTicks` 给的显式刻度），不是按序号排的类别轴 ——
 *     否则 agent 掉线那段时间会被压成 0 宽，看着像什么都没发生；
 *   · 断点照断：某个采样是 null（那一段没数据）就断开重起一笔，不连桥；
 *   · 折线不带点、1.5px、无入场动画（`SERIES` 那三条注释说的就是这些）；
 *   · 悬停时画一条竖线 + 那枚自绘 tooltip（`ChartTooltip`，本来就跟 recharts 解耦，
 *     只是 props 恰好同形）。
 *
 * 尺寸跟着父容器走（`ResizeObserver`）：资源图挂在 `Panel` 的 `h-40` 里，
 * 延迟图挂在 `flex-1` 里，两条路都得撑满。
 */
export type ChartSeries = {
  key: string
  name: string
  color: string
  /** 面积图：线下面填一层同色淡色；折线图不填。 */
  area?: boolean
  /** 区间（band）：这一列的值是 `[低, 高]`，画成两条边之间的一块淡色（Smokeping 那种「烟」）。 */
  band?: boolean
  dash?: string
}

export type ChartRow = { ts: number } & Record<string, number | [number, number] | null | undefined>

/** 左边留给 Y 轴刻度的宽度，与资源图原来的 `Y_WIDTH` 一致（否则各图 x 会错位）。 */
const LEFT = 68
const RIGHT = 8
const TOP = 6
const BOTTOM = 24
/** 刻度字号（与原来 `AXIS.fontSize` 一致）。 */
const FONT = 11
/** 11px 下大约的字符宽，用来判两个 X 刻度标签会不会撞上。 */
const CHAR = 6.2

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null)

/** 取值域（band 那一列是 [低, 高]，两条边都要算进去）。 */
function extentOf(view: ChartRow[], keys: string[]): [number, number] | null {
  let lo = Infinity
  let hi = -Infinity
  for (const row of view) {
    for (const key of keys) {
      const v = row[key]
      const pair = Array.isArray(v) ? v : [v]
      for (const one of pair) {
        const n = num(one)
        if (n === null) continue
        if (n < lo) lo = n
        if (n > hi) hi = n
      }
    }
  }
  return lo === Infinity ? null : [lo, hi]
}

// 自动量程（`domain="auto"`）在 @/lib/format 的 `niceScale`：纯函数、带单测，图表与护栏共用一份。
// 平直线路的「下沿不落到 0 以下」那条护栏就在那里（2026-11-07 修：原实现写在 pad 之后，恒不成立）。

// ★历史存档（2026-10-15）：这里曾有一支「最近视距」下限（`AUTO_MIN_SPAN_RATIO = 0.25`，
//   2026-10-14 深夜加：几 ms 的抖动不再被怼满全高），2026-10-15 站长要求**撤回**——延迟图
//   量程回到「贴数据自身量程」的口径（详情图与卡片走势线同步撤回）。再遇到「要不要加量程
//   下限」的需求，先把两边取舍问清楚（贴数据 = 抖动看得清、但小波动会满屏；带下限 = 安静、
//   但小波动被压平），别再绕回来。


/** 滚轮缩放的跨度下限（单位跟图表走；当前只有延迟图开，= 1ms）：再近就没信息了。 */
const ZOOM_MIN_SPAN = 1
/** 滚轮缩放的顶端封顶：1000 与「数据顶端 × 2」取大——爆表值（超时 3000ms 之类）也留得下余地。 */
const zoomCapOf = (dataHi: number) => Math.max(1000, dataHi * 2)

export function TimeChart({
  rows,
  series,
  hours,
  top = 0,
  unit = "",
  format,
  yFormat,
  label,
  domain = "zero",
  left = LEFT,
  wheelZoom,
  zoomControlsHost,
  renderTooltip,
}: {
  rows: ChartRow[]
  series: ChartSeries[]
  /** 窗口宽度，决定 X 轴标签的粒度（`clockFor`）。 */
  hours: number
  /** `domain="zero"` 时的 Y 轴顶端；刻度是它的四等分。 */
  top?: number
  /** 拼在 Y 轴刻度后面的单位（`%` / `/s` / `ms`），空字符串就不拼。 */
  unit?: string
  /** 悬停 tooltip 里那个值怎么印（用自绘 tooltip 时可以不传）。 */
  format?: (value: number) => string
  /** Y 轴刻度怎么印，默认按原样（最多一位小数）。 */
  yFormat?: (value: number) => string
  /** 给读屏用的一句话（这张图画的是什么）。 */
  label?: string
  /**
   * `zero`：Y 轴从 0 起、刻度是 `quarters(top)`（资源图）。
   * `auto`：Y 轴按数据自身的量程取整齐刻度（延迟轴 —— 那些线路活在一条窄带里，
   *         锚到 0 会把抖动压平；这就是原来 `domain={["auto","auto"]}` 的意思）。
   */
  domain?: "zero" | "auto"
  /** 左边留给 Y 轴刻度的宽度（资源图 68，延迟图 52，与原来逐像素一致）。 */
  left?: number
  /**
   * 给了它（且 `domain="auto"`）就能**用滚轮调整 Y 轴（纵向）范围**：以光标压着的那个
   * 值为锚点收放（缩放后那个值还钉在同一行像素上）、双击图表复位；夹子两道——跨度最小
   * `ZOOM_MIN_SPAN`（1ms）、顶端最高 `zoomCapOf(数据顶端)`。监听是**非 passive** 的：
   * 光标在图上时滚轮归这张图，页面不跟着滚（页面别处照常滚）。
   * 当前只有整页详情的延迟图开（紧凑展开里不开——列表里滚轮要留给翻列表）。
   */
  wheelZoom?: boolean
  /** 缩放按钮的落脚点（整页详情量程那一排右端）。给了就把 `−` / `+` / `重置` 用 portal
   *  送进去；这样按钮不压在绘图区上、不与网格线抢视线，也和量程/削峰同一行同一种文字钮。
   *  不给则不画按钮（滚轮缩放照旧可用）。 */
  zoomControlsHost?: HTMLElement | null
  /** 自定义悬停内容（延迟图用它接 `PingTooltip`）。 */
  renderTooltip?: (row: ChartRow) => React.ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const tip = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [hover, setHover] = useState<number | null>(null)
  const [pointerY, setPointerY] = useState<number | null>(null)
  const [tipH, setTipH] = useState(0)
  // 拖着线平移的基准：按下那一刻的指针 y 与量程（整段拖动都按它算，不跟着每次移动累加）。
  const panRef = useRef<{ y0: number; lo: number; hi: number; moved: boolean } | null>(null)
  // 滚轮缩放出来的手动 Y 范围（null = 自动量程）。
  const [yZoom, setYZoom] = useState<{ lo: number; hi: number } | null>(null)
  // clipPath 的 id：每张图一个（延迟图与资源图会同页共存），`useId` 的冒号等字符剔掉。
  const cid = useId().replace(/[^a-zA-Z0-9_-]/g, "")
  // 换量程（`hours`）＝整页重新取数：横向缩放由调用方（NodeDetail）复位，纵向缩放归本组件管，
  // 跟它一起回自动。
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    setYZoom(null)
  }, [hours])

  // 卡片高度：用来把它夹在绘图区里（别顶出去）。悬停的那一格变了才量一次 —— 带依赖数组
  // 是给 linter 一个交代（不写它会被判成「每次渲染都 setState」），值没变时 setState 会被
  // React 直接丢掉，不会多渲染一轮。
  useLayoutEffect(() => {
    const h = tip.current?.offsetHeight ?? 0
    if (h && h !== tipH) setTipH(h)
  }, [hover, tipH])

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    const ro = new ResizeObserver(read)
    ro.observe(el)
    read()
    return () => ro.disconnect()
  }, [])

  const view = rows

  const w = size.w
  const h = size.h
  const plotW = Math.max(1, w - left - RIGHT)
  const plotH = Math.max(1, h - TOP - BOTTOM)
  // ★时间范围只认真实的正时间戳（2026-11-21 三审）：老 hub 缺 `ts`、或某条采样写成 0 时，
  //   `t0` 会变成 0 —— 于是 X 轴跨到 1970 年、刻度全印成「00:00」（真机复现过：4 枚标签
  //   全是 00:00），整条线还被压到最左侧的一个像素里。这里把非正/非有限的时间戳整行剔掉，
  //   后面的 extent / 画线 / 命中都走这同一份，别再各自读原始 view。
  const timed = view.filter((row) => Number.isFinite(row.ts) && row.ts > 0)
  const t0 = timed.length ? timed[0].ts : 0
  const t1 = timed.length ? timed[timed.length - 1].ts : 1
  const span = Math.max(1, t1 - t0)

  // 刻度：零起点用 quarters(top)，自动档用数据量程取整齐步长。
  const autoExtent = extentOf(timed, series.map((s) => s.key))
  // 零起点的轴顶：容量还没报上来时 `top` 是 0（新节点首次上线、hub 还没报 mem_total /
  // disk_total，或 safeNodes 把整块 metrics 作废而 node.mem_total 仍是 0）。
  // ★兜底值必须**跟着刻度格式器走**（2026-11-07 二审）：`quarters(1)` 在字节轴上印出的四条
  //   刻度是「0 B / 0 B / 0 B / 0 B / 1 B」—— 重复标签且顶格那个数看着像个读数；而在计数轴
  //   上它会变成「0 / 0 / 1 / 1 / 1」（`String(Math.round(v))` 把 0.25/0.5/0.75 全舍成 0 或 1）。
  //   所以按「这一轴印什么」取一档能四分到底的值：
  //     · 字节轴（给了 yFormat）：1024 → 0 B / 256 B / 512 B / 768 B / 1 KB
  //     · 百分比轴（unit 是 %）：4  → 0% / 1% / 2% / 3% / 4%
  //     · 计数轴：4 → 0 / 1 / 2 / 3 / 4
  // （百分比轴与计数轴同一个数：4 四分下来正好是 0/1/2/3/4，两边都是整值。）
  const axisUnit = yFormat ? 1024 : 4
  const zeroTop = top > 0 ? top : axisUnit
  const autoScale =
    domain === "auto"
      ? niceScale(...(autoExtent ?? [0, 1]))
      : { lo: 0, hi: zeroTop, ticks: quarters(zeroTop) }
  // 手动档（滚轮缩放）：边界就是滚出来的精确值、刻度只挑范围内的整齐数（见 innerTicks）——
  // 自动档那套「向外扩到整步长」会把锚点随每次滚动蹭走，滚轮手感靠的就是锚点不漂。
  const scale = yZoom ? { lo: yZoom.lo, hi: yZoom.hi, ticks: innerTicks(yZoom.lo, yZoom.hi) } : autoScale
  const yRange = Math.max(1e-9, scale.hi - scale.lo)

  const x = (ts: number) => left + ((ts - t0) / span) * plotW
  const y = (value: number) => TOP + plotH - ((value - scale.lo) / yRange) * plotH

  // 滚轮监听器只装一次，量程与几何从 ref 里现读（渲染期间写 ref 是「最新值」的标准做法，
  // 放 layout effect 里保证每次渲染后都对齐）。`axisLo/axisHi` 是**自动档轴量程**（niceScale
  // 之后那一段，不是数据本身的量程），滚轮跨度的下限由它推出来 —— 一并放进 ref：挂在外面的话
  // 监听器会闭包住第一次渲染时的旧值（数据晚到一帧就永远按「余量 0」算，见下面 floor），
  // 而把 `autoExtent` 写进依赖数组又会让它每渲染都换一个身份、监听器反复重装。
  // ★为什么用轴量程而不是数据量程（2026-11-07 二审）：数据平直时（整窗都是 20ms）数据量程
  //   是 0，floor 退化成 1e-9、夹子形同不存在；而轴的跨度是 4（18..22），才是「1/4 量程」。
  const wheelRef = useRef({ lo: 0, hi: 0, plotH: 0, axisLo: 0, axisHi: 0, plotW: 0, left: 0 })
  useLayoutEffect(() => {
    wheelRef.current = { lo: scale.lo, hi: scale.hi, plotH, axisLo: autoScale.lo, axisHi: autoScale.hi, plotW, left }
  })
  // 滚轮缩放（`wheelZoom` 且 domain=auto）：非 passive（要 preventDefault 住页面滚动），
  // 光标压着的那个值当锚点收放；夹子两道（跨度 ≥ ZOOM_MIN_SPAN、顶端 ≤ zoomCapOf）。
  useEffect(() => {
    const el = box.current
    if (!el || !wheelZoom || domain !== "auto") return
    const onWheel = (e: WheelEvent) => {
      const st = wheelRef.current
      if (st.plotH <= 0) return
      // ★Ctrl / ⌘ + 滚轮还给它（2026-11-21 三审）：那是**浏览器/系统级缩放**（触控板双指捏合
      //   在 Chrome 里也报成 ctrlKey=true 的 wheel）。吞掉它等于把页面上唯一能放大文字的手势
      //   锁在这张图里，弱视访客想放大读数反而把图缩没了。
      if (e.ctrlKey || e.metaKey) return
      // ★只接管**绘图区**（2026-11-21 三审）：监听器挂在整块容器上，鼠标停在左侧 Y 轴标签
      //   或下方时间轴时本来是想滚页面，却会把图缩掉。这里按几何判一下 —— 横向落在
      //   `[left, left+plotW]`、纵向落在 `[TOP, TOP+plotH]` 才算。
      {
        const r = el.getBoundingClientRect()
        const px = e.clientX - r.left
        const py = e.clientY - r.top
        if (px < st.left || px > st.left + st.plotW || py < TOP || py > TOP + st.plotH) return
      }
      e.preventDefault()
      // deltaMode：0=像素（绝大多数）、1=行、2=页；先归一到「像素」口径。
      let d = e.deltaY
      if (e.deltaMode === 1) d *= 16
      else if (e.deltaMode === 2) d *= 100
      // 单次事件封顶 ±240：每 100 个滚动单位收放约 14%（e^±0.15），一格滚轮（±100/±120）
      // 的观感正好，触控板的小步长也顺；猛甩一下最多按 1.43× 走，不会一步飞天。
      d = Math.max(-240, Math.min(240, d))
      const f = Math.exp(d * 0.0015)
      const rect = el.getBoundingClientRect()
      const ratio = Math.min(Math.max((e.clientY - rect.top - TOP) / st.plotH, 0), 1)
      // 锚点 = 光标当前压着的那个值。缩放后它还钉在同一行像素上——滚轮「手感」的全部就是这一条。
      const anchor = st.hi - ratio * (st.hi - st.lo)
      // 跨度下限：min(1ms, 自动轴量程的 1/4)。亚毫秒线路的自动量程本来就窄于 1ms，固定 1ms 会把
      // 第一格滚轮变成「放大 + 锚点跳走」、下沿贴 0 时更会双向卡死（2026-10-15 审出来，量程数学
      // 与三道夹子都挪进 format.ts 的 zoomSpan，配了单测）。范围从 ref 现读，不闭包旧值。
      // ★这里取的是 `axisLo/axisHi`（niceScale 之后的那一段）：数据平直时数据量程是 0，
      //   按它算出来的 floor 会退化成 1e-9，夹子等于不存在（2026-11-07 二审）。
      const axisSpan = Math.max(0, st.axisHi - st.axisLo)
      const floor = Math.min(ZOOM_MIN_SPAN, Math.max(axisSpan * 0.25, 1e-9))
      // cap 也从轴量程推：数据只有一点点点时 `zoomCapOf(dataHi)` 会把上限压到 1000，
      // 而轴本身可能已经在 1000 以上，那时往上滚一格就被夹回来（看起来像「滚轮失灵」）。
      setYZoom(zoomSpan({ lo: st.lo, hi: st.hi, anchor, ratio, factor: f, floor, cap: Math.max(zoomCapOf(st.axisHi), st.hi) }))
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [wheelZoom, domain])

  // 默认刻度印法：小数位**跟着刻度步长走**（步长 0.25 就印两位）—— 一位小数会把 0.25 印成
  // 「0.3」，网格线画在真值上、标签却对不上（2026-10-15 与同族主题同步）。
  // ★上限不是 3 位（2026-11-21 三审）：步长小于 5e-4 时，3 位小数会把几枚不同的刻度印成
  //   同一个字符串（0.00005 与 0.0001 都印成「0」）—— Y 轴看起来是一排重复的 0。
  //   改成「步长需要几位就给几位」，封顶 20 位（toFixed 的上限）。
  const yDigits = (() => {
    const t = scale.ticks
    if (t.length < 2) return 1
    const stepV = Math.abs(t[1] - t[0])
    if (!Number.isFinite(stepV) || stepV <= 0) return 1
    for (let d = 0; d <= 20; d++) if (Math.abs(Math.round(stepV * 10 ** d) / 10 ** d - stepV) < stepV * 1e-9) return d
    return 20
  })()
  const yLabel = yFormat ?? ((value: number) => (yDigits <= 20 ? value.toFixed(yDigits) : String(value)))
  const xTicks = timed.length > 1 ? timeTicks(t0, t1).filter((t) => t >= t0 && t <= t1) : []
  const clock = clockFor(hours)
  // 撞在一起的刻度标签直接丢掉（原来靠 recharts 的 minTickGap，这里自己算）：
  // 按 11px 的近似字宽排一遍，与前一个标签的右沿重叠就不画。
  // ★两端也要夹（2026-11-21 三审）：原先只挡「与前一个标签重叠」，第一个标签的左沿可能压到
  //   Y 轴标签上、最后一个的右沿可能越出绘图区右沿 —— 而这张 SVG 带 `overflow-visible`，
  //   越界那半截会被画到图表框外面。`left` 是绘图区左沿，`left + plotW` 是右沿。
  //   ★但夹完要保证**至少留一枚**：窄屏（390px 下绘图区只有 ~283px）时，40 分钟窗口的刻度
  //   间距本就贴边，一律 `continue` 会把 X 轴清空（实测：6 枚 → 0 枚）。所以分两轮 ——
  //   先按「边界 + 间距」挑；挑不出东西就退回「只按间距」（宁可让首尾那半截贴边，也不能
  //   让横轴一个字都不印）。
  const pickX = (respectEdges: boolean) => {
    const out: number[] = []
    let edge = -Infinity
    for (const t of xTicks) {
      const half = (clock(t).length * CHAR) / 2
      const cx = x(t)
      if (respectEdges && (cx - half < left || cx + half > left + plotW)) continue
      if (cx - half < edge + 6) continue
      out.push(t)
      edge = cx + half
    }
    return out
  }
  let keptX = pickX(true)
  if (keptX.length === 0) keptX = pickX(false)

  /** 一条曲线：null 断开重起一笔（不连桥）。 */
  const lineOf = (s: ChartSeries) => {
    let d = ""
    let pen = false
    for (const row of timed) {
      const v = num(row[s.key])
      if (v === null) {
        pen = false
        continue
      }
      d += `${pen ? "L" : "M"}${x(row.ts).toFixed(1)},${y(v).toFixed(1)}`
      pen = true
    }
    return d
  }

  /** 面积：每一段连续的点各自闭合成一块（同样不跨断点）。 */
  const areasOf = (s: ChartSeries) => {
    const out: string[] = []
    let run: { x: number; y: number }[] = []
    const flush = () => {
      if (run.length < 2) {
        run = []
        return
      }
      const base = TOP + plotH
      out.push(
        `M${run[0].x.toFixed(1)},${base.toFixed(1)}` +
          run.map((p) => `L${p.x.toFixed(1)},${p.y.toFixed(1)}`).join("") +
          `L${run[run.length - 1].x.toFixed(1)},${base.toFixed(1)}Z`,
      )
      run = []
    }
    for (const row of timed) {
      const v = num(row[s.key])
      if (v === null) {
        flush()
        continue
      }
      run.push({ x: x(row.ts), y: y(v) })
    }
    flush()
    return out
  }

  /** 区间（band）：上沿去、下沿回的一块；同样不跨断点。 */
  const bandsOf = (s: ChartSeries) => {
    const out: string[] = []
    let run: { x: number; lo: number; hi: number }[] = []
    const flush = () => {
      if (run.length < 2) {
        run = []
        return
      }
      const up = run.map((p) => `${p.x.toFixed(1)},${y(p.hi).toFixed(1)}`).join("L")
      const down = [...run].reverse().map((p) => `${p.x.toFixed(1)},${y(p.lo).toFixed(1)}`).join("L")
      out.push(`M${up}L${down}Z`)
      run = []
    }
    for (const row of timed) {
      const pair = row[s.key]
      const lo = num(Array.isArray(pair) ? pair[0] : null)
      const hi = num(Array.isArray(pair) ? pair[1] : null)
      if (lo === null || hi === null) {
        flush()
        continue
      }
      run.push({ x: x(row.ts), lo, hi })
    }
    flush()
    return out
  }

  const indexAt = (clientX: number, el: Element) => {
    const rect = el.getBoundingClientRect()
    const ratio = (clientX - rect.left) / Math.max(1, rect.width)
    // ★按**时间**反查，不能按「序号比例」。x() 是把时间戳线性映射的，而时间轴上的空档
    //   （agent 掉线那几小时 / 探测中途才有数据）会被压成 0 宽 —— 一旦有空档，序号与 x
    //   就分叉：按序号取行会让十字线落在离光标几百像素外，tooltip 报的是另一段时间
    //   （2026-11-06 审出来的）。最近邻取行与绘制用的是同一把尺子。
    const target = t0 + Math.min(1, Math.max(0, ratio)) * span
    let best = 0
    let gap = Infinity
    // ★循环上限必须是 timed.length（不是 view.length）：view 里可能有 ts 非正/非有限的脏行
    //   被 timed 滤掉，按 view.length 遍历会在尾部读 timed[i].ts 抛 TypeError（2026-12-24 二轮审查）。
    for (let i = 0; i < timed.length; i++) {
      const d = Math.abs(timed[i].ts - target)
      if (d < gap) { gap = d; best = i }
    }
    return best
  }

  const hovered = hover === null ? null : timed[Math.min(Math.max(hover, 0), timed.length - 1)]
  const payload = hovered
    ? series.map((s) => ({
        dataKey: s.key,
        name: s.name,
        color: s.color,
        value: num(Array.isArray(hovered[s.key]) ? null : hovered[s.key]),
        payload: hovered as unknown as Record<string, unknown>,
      }))
    : []
  const zoomed = yZoom !== null
  // 「放大 / 缩小」两枚按钮（2026-12-24）：纵轴缩放原先只挂在滚轮上 —— 手机没有滚轮，
  // 竖拖又被浏览器拿去滚页面（触屏是 touch-action: pan-y），等于在手机上完全没法调纵轴。
  // 按钮复用滚轮那套 zoomSpan 夹子（以量程中点为锚点）：`+` 收窄量程（放大），`−` 放宽。
  // 只出现在开了 wheelZoom 的整页详情延迟图（embedded 的小图不显示）。
  const canZoom = !!wheelZoom && domain === "auto"
  const stepZoom = (factor: number) => {
    if (!canZoom) return
    const axisSpan = Math.max(0, autoScale.hi - autoScale.lo)
    const floor = Math.min(ZOOM_MIN_SPAN, Math.max(axisSpan * 0.25, 1e-9))
    const cap = Math.max(zoomCapOf(autoScale.hi), scale.hi)
    const anchor = (scale.lo + scale.hi) / 2
    setYZoom(zoomSpan({ lo: scale.lo, hi: scale.hi, anchor, ratio: 0.5, factor, floor, cap }))
  }

  return (
    // `data-chart`：给护栏一个稳定锚点（仓库里 `data-latency` / `data-card-style` 同一套做法）。
    // 换实现（recharts → 自绘）时，按 `.recharts-surface` 那种类名找的判据会静默变成 0。
    /* `select-none`：拖动平移时浏览器会顺手起一个选区、把扫过的刻度与 tooltip 文字划成蓝底
       （2026-10-15 与同族主题同步）。图表这一块没有可选的正文，整块关掉最省事。
       缩放按钮 2026-12-24 起已 portal 到量程栏，不在图表内。 */
    <div ref={box} data-chart="" className="relative h-full w-full select-none">
      {w > 0 && h > 0 && (
        <svg width={w} height={h} role="img" aria-label={label} className="overflow-visible">
          {/* 绘图区的裁剪框：滚轮把量程缩窄后，超出范围的值不再画到轴外去（留一点溢出到
              tooltip / 刻度那一圈才要 `overflow-visible`，曲线本身必须夹在框里）。自动档
              本来就装得下，有它也不变样。折线 / 面积 / 区间三块共用这一条。 */}
          <defs>
            <clipPath id={cid}>
              <rect x={left} y={TOP} width={plotW} height={plotH} />
            </clipPath>
          </defs>
          {/* 网格：只画横线（原来 `vertical={false}`），虚线、用边框色。 */}
          {scale.ticks.map((v) => (
            <line
              key={`g${v}`}
              x1={left}
              x2={left + plotW}
              y1={y(v)}
              y2={y(v)}
              className="stroke-border"
              strokeDasharray="3 3"
              strokeWidth={1}
              shapeRendering="crispEdges"
            />
          ))}
          {/* Y 轴刻度：首末两枚要各夹进来 8px —— 11px 字的实际包围盒有 15px 高
              （top = y − 9.2，实测），顶格那枚不夹就会冒出绘图区（护栏
              verify_detail_charts 的「不冒出绘图区」会当场报红）。夹的代价是最上/最下
              两条网格线与标签差 8px；要消掉它得把 TOP 加高 8px（绘图区整体矮一截），
              属视觉改动，先按现状保留。 */}
          {scale.ticks.map((v) => (
            <text
              key={`y${v}`}
              x={left - 6}
              y={Math.min(Math.max(y(v), TOP + 8), TOP + plotH - 8)}
              textAnchor="end"
              dominantBaseline="middle"
              fontSize={FONT}
              fill="currentColor"
            >
              {`${yLabel(v)}${unit}`}
            </text>
          ))}
          {/* X 轴刻度 */}
          {keptX.map((t) => (
            <text key={`x${t}`} x={x(t)} y={TOP + plotH + 14} textAnchor="middle" fontSize={FONT} fill="currentColor">
              {clock(t)}
            </text>
          ))}
          <g clipPath={`url(#${cid})`}>
          {series.map((s) =>
            s.band
              ? bandsOf(s).map((d, i) => <path key={`b${s.key}${i}`} d={d} fill={s.color} fillOpacity={0.16} stroke="none" />)
              : null,
          )}
          {series.map((s) =>
            s.area ? (
              areasOf(s).map((d, i) => <path key={`a${s.key}${i}`} d={d} fill={s.color} fillOpacity={0.15} stroke="none" />)
            ) : null,
          )}
          {/* 线：band 那一列没有线（它的值是 [低, 高]，画成一块区间），别给它生成空路径。 */}
          {series.filter((s) => !s.band).map((s) => (
            <path
              key={`l${s.key}`}
              d={lineOf(s)}
              fill="none"
              stroke={s.color}
              strokeWidth={1.5}
              strokeDasharray={s.dash}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ))}
          </g>
          {/* 悬停竖线（原来 `CURSOR` 那枚）。 */}
          {hovered && (
            <line x1={x(hovered.ts)} x2={x(hovered.ts)} y1={TOP} y2={TOP + plotH} className="stroke-border" strokeWidth={1} />
          )}
          {/* 命中层：整块绘图区接指针，按 x 找最近的那个点；`wheelZoom` 那档还能拖着线上下平移。 */}
          <rect
            x={left}
            y={TOP}
            width={plotW}
            height={plotH}
            fill="transparent"
            // `pan-y`：手机上竖着划仍然滚页面（平移是鼠标手势，触屏不抢）。光标用默认箭头。
            style={{ touchAction: "pan-y" }}
            onMouseMove={(e) => {
              if (view.length === 0) return
              setHover(indexAt(e.clientX, e.currentTarget))
              // 卡片要跟着鼠标走，所以纵坐标也记下来（原来是钉在图表顶端的）。
              const rect = (e.currentTarget as SVGRectElement).getBoundingClientRect()
              setPointerY(Math.min(Math.max(e.clientY - rect.top, 0), rect.height))
            }}
            onMouseLeave={() => {
              setHover(null)
              setPointerY(null)
            }}
            onPointerDown={(e) => {
              if (!wheelZoom || e.button !== 0 || plotH <= 0) return
              // 捕获失败不该让整段拖动失效（指针已经消失、或合成事件没有有效 id 时会抛）。
              try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* 无所谓 */ }
              // 基准取**当前显示中的**量程：没缩过就是自动档那一段（照样能拖，拖完即手动档）。
              panRef.current = { y0: e.clientY, lo: scale.lo, hi: scale.hi, moved: false }
            }}
            onPointerMove={(e) => {
              const st = panRef.current
              if (!st) return
              // 没按住左键却还挂在拖动里（捕获失败 + 松手落在图外那条路径）就当场清掉。
              if ((e.buttons & 1) === 0) { panRef.current = null; return }
              const dy = e.clientY - st.y0
              // 3px 死区：只是点一下不该把量程挪走。
              if (!st.moved && Math.abs(dy) < 3) return
              st.moved = true
              const span = st.hi - st.lo
              // 1px = span/plotH：像素位移原样换算成值位移 —— 线就钉在光标上跟着走。
              let shift = (dy / plotH) * span
              // 整段一起停（夹的是**位移**，不是各自收边）：下沿不越 0、顶端不越封顶。
              const cap = Math.max(zoomCapOf(autoExtent?.[1] ?? 0), st.hi)
              shift = Math.min(Math.max(shift, -st.lo), cap - st.hi)
              setYZoom({ lo: st.lo + shift, hi: st.hi + shift })
            }}
            onPointerCancel={() => {
              // ★触屏竖划时浏览器接管手势、对这层派发的是 pointercancel（不会再有 pointerup）：
              //   这里顺手把平移状态也清掉。
              panRef.current = null
            }}
            onPointerUp={() => {
              panRef.current = null
            }}
            onDoubleClick={() => {
              // 双击 = 复位：量程回到自动档，与那枚「重置」按钮同效。
              setYZoom(null)
            }}
          />
        </svg>
      )}
      {/* 纵轴缩放控件（整页详情的延迟图）：交给 NodeDetail 量程那一排右端的宿主节点 ——
          不压在绘图区上（2026-12-24 站长说浮在图里的带框方块突兀）。样式跟量程按钮同一档：
          无边框文字钮、悬停浅底；缩放过才多出一枚「重置」（滚轮纵缩 + 拖线平移都归位，
          双击图表同效）。 */}
      {canZoom && zoomControlsHost && createPortal(
        <span className="inline-flex items-center gap-0.5 text-xs text-muted-foreground">
          <span className="mr-0.5 select-none">纵轴</span>
          <button
            type="button"
            onClick={() => stepZoom(1.3333)}
            title="缩小纵轴（放宽范围）"
            aria-label="缩小纵轴"
            className="tap tap-y-6 grid size-6 place-items-center rounded-md text-sm leading-none text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            −
          </button>
          <button
            type="button"
            onClick={() => stepZoom(0.75)}
            title="放大纵轴（缩窄范围）"
            aria-label="放大纵轴"
            className="tap tap-y-6 grid size-6 place-items-center rounded-md text-sm leading-none text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            +
          </button>
          {zoomed && (
            <button
              type="button"
              onClick={() => setYZoom(null)}
              title="重置缩放（双击图表同效）"
              aria-label="重置缩放"
              className="tap tap-y-6 ml-0.5 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              重置
            </button>
          )}
        </span>,
        zoomControlsHost,
      )}
      {hovered && (
        <div
          ref={tip}
          className="pointer-events-none absolute z-30"
          // 纵向**跟着鼠标**走（原来是钉在图表顶端）：以光标为中心，再夹在绘图区里 ——
          // 上下两头各留一点，别顶出图外，也别盖住 x 轴标签。
          // 横向仍贴着光标那条竖线（靠右时翻到左边），与原来一致。
          style={{
            top: Math.min(Math.max((pointerY ?? plotH / 2) - tipH / 2 + TOP, TOP), Math.max(TOP, TOP + plotH - tipH)),
            ...(x(hovered.ts) > left + plotW - 150
              ? { right: w - x(hovered.ts) + 8 }
              : { left: x(hovered.ts) + 8 }),
          }}
        >
          {renderTooltip ? (
            renderTooltip(hovered)
          ) : (
            <ChartTooltip active label={hovered.ts} payload={payload} format={format ?? ((v: number) => String(v))} />
          )}
        </div>
      )}
    </div>
  )
}
