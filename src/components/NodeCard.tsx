import { useRef, useState, type ComponentType, type ReactNode } from "react"
import {
  ArrowDown, ArrowDownUp, ArrowUp, CalendarClock, Cpu, HardDrive, Lock, MemoryStick,
} from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Card } from "@/components/ui/card"
import { LatencyPanel } from "@/components/Latency"
import { TextHighlight } from "@/components/TextHighlight"
import { Meter } from "@/components/Meter"
import type { Node } from "@/lib/api"
import { flagWidth } from "@/lib/flags"
import { FOREVER, baseOf, bytes, cycleName, daysUntil, money, pair, percent, rate, uptime } from "@/lib/format"
import { remarkChips, type RemarkChip } from "@/lib/notes"
import { remarksOnCards, type RemarkPlacement } from "@/lib/site-settings"

/**
 * This period's usage as the plan meters it. The hub computes it; the switch
 * below serves only a hub from before `month_used`.
 *
 * ★两个 `month_*` 计数缺失时按 0 兜（与 summary.ts 对 day_rx / day_tx 的处理同一套，
 *   2026-11-07）：缺一个就是 NaN，而 NaN 会顺着 percent() 进进度条的 width（"NaN%" 是
 *   非法声明，浏览器丢掉之后块仍是 auto，条反而**画满**），读数还会印成「NaN%」。
 */
export function monthUsage(node: Node): number {
  if (typeof node.month_used === "number") return node.month_used
  const rx = node.month_rx || 0
  const tx = node.month_tx || 0
  switch (node.traffic_mode) {
    case "up":
      return tx
    case "down":
      return rx
    case "max":
      return Math.max(rx, tx)
    default:
      return rx + tx
  }
}

// A node that has reported once has told the hub its shape -- cores, memory,
// disk -- and the hub retains its traffic totals whether connected or not. A node
// that never connected is the only case with nothing to show.
export function deployed(node: Node) {
  return node.cpu_cores > 0 || node.mem_total > 0
}

/**
 * 离线了多久（秒）。优先用 hub 算好的 `last_seen_ago`——它按 **hub 的时钟**算，而拿
 * `last_seen` 减访客浏览器的时钟会在访客时钟偏了时报出错误的时长（快 8 小时就显示成
 * 「离线 8 小时」，hub 1.4.0 起专门下发这个字段就是为了替掉那种算法）。老 hub（1.4.0
 * 之前）没有这个 key，退回按 `last_seen` 自己算；从未上报（last_seen 为 0）得 0，
 * 调用方按「不足一分钟」处理。
 */
export function offlineSeconds(node: Node): number {
  if (typeof node.last_seen_ago === "number") return Math.max(0, node.last_seen_ago)
  return node.last_seen ? Math.max(0, Date.now() / 1000 - node.last_seen) : 0
}

// 上游那枚「圆点 + 在线时长」徽章（Status）已随本主题删除：卡片与详情页都不再挂它，
// 详情页把同一个时长写进了信息项里的「在线时间」（见 NodeDetail 的 onlineFor）。
// 要恢复，去上游 monitor-theme-default 的 v1.1.0 取回该组件，并把 index.css 里
// --online / --offline 两个色值一起加回来。
//
// 详细档标题行前那枚状态点（StatusDot）也一并撤了：那一点紧贴国旗、挤在名字前头，
// 位置局促；何况在线与否在下面的 MetaRow 里已写成「在线 …」的文字，不必再用一枚
// 无标签的圆点重复一遍。标题行现在只剩「旗子 + 名字」。

/**
 * Where the machine is: its flag, or the bare code for one the set lacks.
 *
 * 旗子是主题自带的静态文件（`/flags/<CC>.svg`，258 面，按 ISO 3166-1 alpha-2
 * 命名）：常规旗面是 36×36 画布上居中的 36×26 一块；方旗 / 窄旗不能硬塞进 24×18 的框
 * （`object-cover` 会在两侧露透明、缩成中间一小块）——CH 瑞士、VA 梵蒂冈是 26×26 方旗
 * （画 18×18），BE 比利时是 30×26（画 20.77×18），NP 尼泊尔是 20×26 的双三角旗
 * （画 13.85×18，四角透明是旗形本身）。这四个文件的 viewBox 已裁到旗面本身，宽度见
 * `flagWidth()`。
 * 按国家码现取一张：访客只会下载页面上真正出现的那几面旗，不必把整套打进 bundle。
 *
 * 取不到就退回文字徽标——国家码不在这 258 面里（hub 偶尔给出 XA 这类非 ISO 码）、
 * 或者旗子文件没被装上，都走这一条，不留一枚破图。
 */
export function Country({ node }: { node: Node }) {
  // ★记「哪个码」失败，而不是一个布尔（2026-11-21 三审）：同一个卡片（key=id 不变）的国家码
  //   从 A 改成 B 时，A 曾经 404 过的话 B 也就永久退化成文字徽标、不再尝试图片。
  const [badCode, setBadCode] = useState<string | null>(null)
  const code = (node.country || "").trim().toUpperCase()
  if (!code) return null
  if (badCode === code) {
    return (
      <Badge variant="outline" className="shrink-0 font-normal text-muted-foreground">
        {code}
      </Badge>
    )
  }
  // ★v=4（2026-12-20）：CH / VA 裁成正方形旗面、BE 裁成 30×26 旗面后按旗面比例定宽
  //   （见 flagWidth）；文件名没变，带个版本让旧缓存不命中。
  const w = flagWidth(code, 18)
  return (
    <img
      src={`/flags/${code}.svg?v=4`}
      alt={code}
      title={code}
      width={w !== undefined ? Math.round(w) : 24}
      height={18}
      loading="lazy"
      // 默认 24×18（4:3）：比一行 12px 的字高一档才看得清，1px 描边让日本、波兰这类
      // 白底旗在卡片上仍有边界。36×36 画布里的旗面只占中间 36×26，`object-cover`
      // 正好裁掉上下空白；方旗 / 窄旗 / 异形旗（CH、VA、BE、NP）高度同样 18，宽度按旗面
      // 比例走 `style.width`（方旗就是比方块，不再硬塞进 24 宽；NP 的四角透明是双三角旗形
      // 本身）。`-translate-y-px` 抵消行盒与图标基线之间的 1px 落差。
      style={w !== undefined ? { width: w } : undefined}
      className="h-[18px] w-6 shrink-0 -translate-y-px rounded-[3px] object-cover ring-1 ring-border/70"
      onError={() => setBadCode(code)}
    />
  )
}

/* ------------------------------------------------------------------ 详细档的小件 */

/** 详细档第二行左边那句「在线 …」。没接入的节点没有时长可说，返回 null。 */
function onlineText(node: Node): string | null {
  if (node.online) return node.metrics ? `在线 ${uptime(node.metrics.uptime)}` : "在线"
  if (!deployed(node)) return null
  const down = offlineSeconds(node)
  return down >= 60 ? `离线 ${uptime(down)}` : "离线"
}

/**
 * 价格与计费周期：**卡片（详细档第二行）与整页详情共用这一处**。
 * 价格 0 不写：hub 后台那一格写着「留空或 0 为免费」，把「没填」也印成「免费」是在替站长断言。
 */
export function priceText(node: Node): string | null {
  return node.price > 0 ? money(node.price, node.currency) : null
}

export function cycleText(node: Node): string | null {
  if (node.price <= 0) return null
  return cycleName(node.billing_cycle)
}

/**
 * 到期还剩多少天。优先用 hub 算好的 `expires_in`：它按 hub 的时区算，还会给在线节点
 * 顺延到期日，访客自己按浏览器时钟算会在顺延前的那几个小时里显示成「已过期」。只有
 * 旧 hub 没这个 key 时，才退回按 `expires_at` 自己数。
 */
export function expiryText(node: Node): string | null {
  const days = node.expires_in !== undefined ? node.expires_in : daysUntil(node.expires_at)
  if (days === null || days === undefined) return null
  if (days < 0) return `已过期 ${-days} 天`
  if (days === 0) return "今天到期"
  return `剩余 ${days} 天`
}

/**
 * 到期读数的排版：数字与「天」之间换成**不断行空格**（U+00A0）—— 宽卡里整条文本与线上
 * 一字不差（同一份字体、同一条文本，逐像素相同）；窄卡放开折行后，断点只可能落在
 * 「剩余｜280 天」之间那个普通空格上，不会把「…280」与「天」拆散（CJK 默认每个字都是
 * 断点，会折出孤零零一个「天」）。不额外套 span 也是为这条逐像素相同服务：文本节点
 * 边界会改变字形的亚像素排布。其余几种文案（今天到期 / 无期限）本来就短，原样返回。
 */
function ExpiryReading({ node }: { node: Node }) {
  const days = node.expires_in !== undefined ? node.expires_in : daysUntil(node.expires_at)
  const text = (expiryText(node) ?? "无期限").replace(/(\d) 天$/, "$1\u00A0天")
  // 快到期 / 已过期是唯一需要「被看见」的例外：沿用概览页那套琥珀/珊瑚语义色，
  // 其余读数维持黑灰。同一口径也在宽卡、紧凑表的到期列上。
  if (typeof days === "number" && days <= 7) {
    return <span className={`font-medium ${days < 0 ? "text-[var(--destructive)]" : "text-[var(--warn-ink)]"}`}>{text}</span>
  }
  return <>{text}</>
}

/**
 * 详细档第二行：左「在线时长」、右「价格 / 周期」——**备注不再重排这一行**
 * （改版前它会把价格挤进第三枚读数盒、把到期日藏起来；现在这两样都留在原位）。
 */
function MetaRow({ node }: { node: Node }) {
  const online = onlineText(node)
  const price = priceText(node)
  const cycle = cycleText(node)
  if (!online && !price) return null
  return (
    <div data-meta="" className="mt-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
      <span className={"truncate" + (node.online ? "" : " text-[var(--destructive)]")}>{online}</span>
      {price && <span className="tnum shrink-0">{cycle ? `${price} / ${cycle}` : price}</span>}
    </div>
  )
}

/**
 * 详细档那三枚读数盒：实时速率 / 累计总量 / 剩余时间。一层浅底把它们与上下的网格分开，
 * 像仪表盘上嵌进去的读数窗——前两个对应「此刻」与「累计」，第三个上面是本机还剩多久、
 * 下面一行写到期日。
 *
 * 排布：三枚**永远同一行**（站长 2026-10-14 定的形态）；薄的地方由 CSS 按卡片宽度让位
 * （见 index.css 的 `[data-stats]`：窄卡里到期图标隐藏、日期行去掉缩进）。这里的 props
 * 透传是给那段 CSS 认盒子用的（`data-stat="speed|total|expiry"`）。
 */
function InfoBox({ children, ...rest }: { children: ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...rest} className="min-w-0 space-y-1.5 overflow-hidden rounded-md bg-muted/60 px-2 py-2 text-xs">
      {children}
    </div>
  )
}

function Stat({ icon: Icon, children, wrap }: {
  icon: ComponentType<{ className?: string }>
  children: ReactNode
  /** 窄卡里超宽时允许在空格处折行（到期读数用，见 .stat-wrap 的容器查询）。 */
  wrap?: boolean
}) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <Icon className="size-3 shrink-0" />
      <span className={wrap ? "tnum truncate stat-wrap" : "tnum truncate"}>{children}</span>
    </span>
  )
}

// Traffic uses the plan's own counting rule, so the bar matches the quota the
// node is billed against.
function trafficFoot(node: Node) {
  // 节点自己的流量按商家进制写（hub 1.6.0 的 `traffic_base`），数字才与商家后台一致；
  // 百分比与进度条不受影响（额度字节本身已是商家算法换算过的）。
  const base = baseOf(node)
  return node.traffic_limit > 0
    ? pair(monthUsage(node), node.traffic_limit, base)
    : `${bytes(monthUsage(node), undefined, base)} / ${FOREVER}`
}

/**
 * 备注小卡片：**私有那几枚带锁 + 描边**（仅自己可见），公有那几枚实心 `secondary`。
 * 卡片（详细 / 经典 / 延迟三档的标题行右端）与整页详情、紧凑展开行共用这一套——写法只有一处，
 * 合并后的次序（私有在前、公有在后）也由 `@/lib/notes` 的 `remarkChips` 一处决定。
 */
export function RemarkChips({ chips, max = "full", keep = false, compact = false }: { chips: RemarkChip[]; max?: string; keep?: boolean; compact?: boolean }) {
  return (
    <>
      {chips.map((c, i) => (
        <Badge
          key={i + "-" + c.text}
          variant={c.own ? "outline" : "secondary"}
          // keep（详细档标题行那一格）：小卡片保持自然宽度、不许被挤扁 —— 否则四枚会各自缩成
          // 「仅自…」这种两个字的残片（实测踩过）。放不下的部分由外层裁掉、在悬浮层里看全。
          // compact（「宽卡」底注那一档，2026-10-16）：收成 11px 字 + 14px 行盒 + 无内边距 = 16px 高，
          // 正好塞进底注那行（h-4）——卡片高度不因有没有备注而变（其余几档照旧用默认档）。
          // ★行盒给到 14px（leading-3.5）而不是 11px：11px 的行盒会把中文字形上下各裁掉半像素
          //   （Inter 11px 的字体框 ascent+descent ≈ 13.3px）；py 用 [0px] 这种任意值压掉基类的
          //   py-0.5（Tailwind 把任意值排在后面，可靠）。两者一凑，高度还是 16px。
          className={(keep ? "shrink-0 " : "min-w-0 shrink ") + "font-normal " + (c.own ? "gap-1 text-muted-foreground " : "") + (compact ? "px-1.5 py-[0px] text-[11px] leading-3.5" : "")}
          style={{ maxWidth: max === "full" ? undefined : max }}
          title={c.own ? "仅自己可见：" + c.text : c.text}
        >
          {c.own && <Lock className="size-3 shrink-0" aria-hidden />}
          <span className="min-w-0 truncate">{c.text}</span>
        </Badge>
      ))}
    </>
  )
}

export function NodeCard({ node, onOpen, onOpenLatency, onWarm, latencyLines, cardStyle, remarkPlacement, terms, selected }: {
  node: Node
  onOpen: () => void
  /** 点卡面那组「三网延迟」的行：绕开默认页签，直达详情的「网络延迟」（没有延迟块时不挂）。 */
  onOpenLatency?: () => void
  /** 指针或键盘刚落到这张卡片上：先把手头这块 chunk（详情页的图表那 391KB）取回来。 */
  onWarm?: () => void
  latencyLines: string
  cardStyle: "classic" | "latency" | "detailed" | "plain"
  /** 「备注显示位置」：`detail` 时卡片这一侧一枚都不摊（整页详情照旧，见 NodeDetail）。 */
  remarkPlacement?: RemarkPlacement
  /** 搜索命中词：名字里描色（见 Highlight）。没在搜时是空数组。 */
  terms?: string[]
  /** 键盘光标（↑↓）停在这张卡上：加一圈描边。 */
  selected?: boolean
}) {
  const m = node.metrics
  // 详细档：图标、元信息行与三枚读数盒都只在它里面出现；配色仍与另外两档同一套灰。
  const detailed = cardStyle === "detailed"
  // 经典档：底部是 2×2 四格、不含延迟；备注与「延迟」档一样摊在标题行右端（ⓘ 浮层 2026-10-30 撤掉）。
  // 简约档：结构、内容、位置与经典档完全一致，只换一套视觉处理——标签改用前景色、
  // 进度条压到 4px、底注降到 11px、名字加粗一档、格子间距收紧（见下方各处 plain 分支）。
  // ★ 按站长的口径，简约档**不显示公开备注**（其余四档都显示），这一档保持原样。
  const plain = cardStyle === "plain"
  // 这台机器的备注（见 @/lib/notes）：私有在前（仅自己可见）、公有在后，都拆成一枚枚小卡片。
  // 备注那一串：先按「备注显示位置」判这一侧要不要摊，再交给 @/lib/notes 拆（私有在前、公有在后）。
  const chips = remarksOnCards(remarkPlacement ?? "both") ? remarkChips(node) : []
  // ★2026-10-30（站长要求）：**经典 / 延迟两档右上角那枚 ⓘ 浮层撤掉**（它里面原本是备注 +
  // 在线时间 + 价格 + 到期，经典档还多一块三网延迟）。在线时间/价格/到期已搬进整页详情
  // （见 NodeDetail 的信息格），卡片上不再留任何浮层。这两档的备注因此改为**直接摊在标题行
  // 右端**（与「详细」档同一处）——整块删掉的话，站长在后台设的「卡片与详情页都显示」就只
  // 对四档生效了。这里不给它们 hover 浮层：站长要的就是「这两档不再有浮窗」。
  const inlineChips = chips.length > 0 && (detailed || cardStyle === "classic" || cardStyle === "latency")
  // 「详细」档标题行那一格：悬停弹悬浮层，把放不下的备注看全（只有这一档有）。
  const [titlePeek, setTitlePeek] = useState(false)
  const titlePeekRef = useRef<HTMLSpanElement>(null)

  // 卡片底部那一行网络：经典、简约、延迟三档共用**同一个节点**——一行两段，
  // 左边实时速率（前景色）、右边累计总量（弱化灰），上面一条分隔线；箭头用文字
  // ↓ ↑ 而不是图标，这样整段能原样复制成「↓ 88 B/s ↑ 312 B/s」。
  // 延迟档原本是「上下行各一组、组内用分隔点连起来」的两端式，按要求与经典/简约
  // 看齐后改成这条；三档同一个节点也是护栏里「逐项相同」那条等价断言的前提。
  // `data-net` 是给护栏认这一行的锚点（原来的判据按 2×2 那格的类名找，改版后会失配）。
  // 这一行归**简约 / 延迟**两档（它们共用同一个节点，「看齐」因此在结构上恒成立）。
  const netRow = (
    <div data-net="row" className="tnum mt-3 flex items-center justify-between gap-2 border-t pt-2.5 text-xs">
      <span className="truncate">{m ? `↓ ${rate(m.net_rx)} ↑ ${rate(m.net_tx)}` : "—"}</span>
      <span className="truncate text-muted-foreground">
        {`↓ ${bytes(node.total_rx, undefined, baseOf(node))} ↑ ${bytes(node.total_tx, undefined, baseOf(node))}`}
      </span>
    </div>
  )

  // 经典档底部＝**原本的 2×2 四格**：速率一行、总量一行（与上面读数格同两条列），
  // 箭头是文字 ↓ ↑（不是图标，整段可原样复制），第一行的数值用前景色、箭头与整行总量弱化。
  // 它和上面那条一行两段不是一回事——经典恢复原样后，这两档已经不再同版式。
  const netGrid = (
    <div data-net="grid" className="tnum mt-4 grid grid-cols-2 gap-x-4 gap-y-2 border-t pt-4 text-xs">
      <span>
        <span className="text-muted-foreground">↓</span> {m ? rate(m.net_rx) : "—"}
      </span>
      <span>
        <span className="text-muted-foreground">↑</span> {m ? rate(m.net_tx) : "—"}
      </span>
      <span className="text-muted-foreground">↓ {bytes(node.total_rx, undefined, baseOf(node))}</span>
      <span className="text-muted-foreground">↑ {bytes(node.total_tx, undefined, baseOf(node))}</span>
    </div>
  )

  return (
    <Card
      onClick={onOpen}
      // 摸到卡片（悬停 / 键盘 Tab 到它 / 手指按下）就先取详情那块 chunk：真要打开的人，
      // 鼠标按下去之前多半已经碰过这张卡了。见 App 的 warmDetail。
      onPointerOver={onWarm}
      onFocus={onWarm}
      onTouchStart={onWarm}
      // min-w-0: a grid item sizes to its content unless told otherwise, and the
      // name line below does not wrap, so on a phone the card would grow past its
      // column and scroll the page sideways. The truncate inside only takes effect
      // once the card is allowed to be narrower.
      // 键盘光标（搜索框里 ↑↓ 选中的那台）停在上面时加一圈 2px 描边：用 outline 而不是
      // border/ring —— 不占盒宽、不改网格（用 border 会让这张卡大一圈、把邻居挤动）。
      // data-node-card 是滚动定位（见 App 的 NodeList）与护栏共用的锚点；
      // data-selected 是「当前被键盘选中」的标记（护栏读它，不用去解析类名）。
      data-node-card={node.id}
      data-selected={selected ? "1" : undefined}
      // 焦点环显式写全（2026-11-07 二审）：卡是列表页最主要的交互单元（role=button + tabIndex），
      // 原先只有「搜索框 ↑↓ 选中」才挂 outline，Tab 聚焦时走的是全局 `outline-ring/50` ——
      // 亮色 1.76:1、暗色 2.05:1，远低于 WCAG 2.2 的 3:1，键盘用户等于看不见焦点。
      // 与 Summary / CompactList / DetailScroll 三处逐字一致（全值的 `outline-foreground`：
      // 用正文色而不是 --ring —— 后者在亮色下只有 3.5:1，见 index.css 那段注释）。
      className={`min-w-0 cursor-pointer gap-0 p-4 transition-colors hover:border-foreground/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground ${selected ? "outline-2 outline-offset-1 outline-ring" : ""}`}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onOpen())}
    >
      {/* 一行身份：旗子在前、名字在后。原先的三段（名称 + 国家徽标 / 系统·虚拟化·
          架构那一行 / 右侧的状态与到期两行）在这里收成一行——列表页一眼要看的是
          哪台机器、还剩多少余量；系统与到期在详情页写得更全，挤在卡片上只会把
          名字推到省略号。 */}
      <div className="flex min-w-0 items-center gap-2">
        <Country node={node} />
        {/* 简约档只把名字加粗一档（参考站是 600），文字与位置照旧。搜索命中处描色（Highlight：
            mark 不改变 textContent，既有文案断言照旧；没在搜时它原样返回，零影响）。 */}
        <h3 className={`min-w-0 truncate ${plain ? "font-semibold" : "font-medium"}`} title={node.name}><TextHighlight text={node.name} terms={terms} /></h3>
        {/* 「详细」档的备注：挂在**标题行右端**——名字下面那一行、读数格、
            三枚读数盒一概不动（早先那套「把价格挤进读数盒、把到期日藏起来」的重排已经取消）。
            写法与公开备注那几处一致：逗号分隔＝多枚，一枚一枚各自成卡片。
            ★名字优先：名字那格照旧（可截断），备注这格 `grow basis-0` —— flex 基准尺寸是 0，
            所以它**从不参与「谁先被压」的竞争**：名字先拿满自己内容需要的宽度，剩下的才给备注，
            备注拿到多少由容器余量与上限（窄屏 40%、≥sm 55%）决定，不够就自己截断。
            早先写的是「两边都让一点 + 备注 [flex-shrink:100]」：那在手机 390 + 长名字时仍会让
            名字少 2px 并被截断（护栏实测 175 → 173px），因为 shrink 是按「收缩系数 × 基准尺寸」
            分摊的，只要备注有基准尺寸就会分走一点。
            极端情况（名字特别长）下备注会被压到看不见 —— 刻意的取舍：宁可备注隐身，也不动机器名。
            ★「经典」「延迟」两档 2026-10-30 起也挂在这里（它们右上角那枚 ⓘ 浮层已撤掉）
              ——只是不弹 hover 浮层；「简约」档不挂（站长的口径），「紧凑」档收在展开行量程栏那格（见 NodeDetail）。 */}
        {inlineChips && (
          /* 备注：**只占一行**（零行高、名字不受影响），放不下的部分裁在边缘外。
             「详细」档鼠标移到这一格上会弹悬浮层看全（多枚、完整文字）；经典 / 延迟两档
             **不弹**——它们这一轮刚把 ⓘ 浮层撤掉，再挂一个 hover 浮层等于换个地方长回来。
             ★悬浮层必须挂在这个**没有 overflow-hidden** 的外层上，否则会被裁掉看不见。 */
          <span
            ref={titlePeekRef}
            className="relative ml-auto flex min-w-0 max-w-[40%] grow basis-0 items-center justify-end sm:max-w-[55%]"
            onPointerEnter={detailed ? () => setTitlePeek(true) : undefined}
            onPointerLeave={detailed ? () => setTitlePeek(false) : undefined}
          >
            {/* ★`justify-start`（不是 end）：右对齐时溢出会往**左**跑，被裁掉的就成了排在最前面的
                私有那枚——而它是站长最想一眼看到的；左对齐则是尾巴被裁，前几枚完整。 */}
            <span data-remark="title" className="flex min-w-0 items-center justify-start gap-1 overflow-hidden">
              <RemarkChips chips={chips} max="9rem" keep />
            </span>
            {detailed && titlePeek && (
              <span
                data-remark-panel
                className="absolute right-0 top-5 z-20 flex w-max max-w-[18rem] flex-wrap justify-end gap-1 rounded-md border bg-popover px-2 py-1.5 shadow-md"
              >
                <RemarkChips chips={chips} />
              </span>
            )}
          </span>
        )}
      </div>

      {/* One layout for both states: a disconnected node still knows its
          cores, memory, disk size and traffic totals, and showing those with
          the live figures blank beats a stretched card with one line in it. */}
      {deployed(node) ? (
        <>
          {detailed && <MetaRow node={node} />}

          <div className={`mt-4 grid grid-cols-2 gap-x-4 ${plain ? "gap-y-3" : "gap-y-4"}`}>
            {/* The core count belongs beside the word CPU: it is what the
                percentage and the load averages are both measured against. */}
            <Meter
              plain={plain}
              icon={detailed ? Cpu : undefined}
              label={plain
                ? <>CPU <span className="text-muted-foreground">{node.cpu_cores} 核</span></>
                : `CPU ${node.cpu_cores} 核`}
              pct={m ? m.cpu : null}
              foot={m ? m.load.map((n) => n.toFixed(2)).join(" ") : "—"}
            />
            <Meter
              plain={plain}
              icon={detailed ? MemoryStick : undefined}
              label="内存"
              pct={m ? percent(m.mem_used, m.mem_total) : null}
              foot={m ? pair(m.mem_used, m.mem_total) : node.mem_total > 0 ? bytes(node.mem_total) : "—"}
            />
            <Meter
              plain={plain}
              icon={detailed ? HardDrive : undefined}
              label="硬盘"
              pct={m ? percent(m.disk_used, m.disk_total) : null}
              foot={m ? pair(m.disk_used, m.disk_total) : node.disk_total > 0 ? bytes(node.disk_total) : "—"}
            />
            <Meter
              plain={plain}
              icon={detailed ? ArrowDownUp : undefined}
              label="流量"
              pct={node.traffic_limit > 0 ? percent(monthUsage(node), node.traffic_limit) : null}
              empty={FOREVER}
              foot={trafficFoot(node)}
            />
          </div>

          {cardStyle === "classic" ? (
            netGrid
          ) : cardStyle === "plain" ? (
            netRow
          ) : cardStyle === "latency" ? (
            <>
              {/* 延迟档底部与「简约」同一行版式（就是上面那同一个 netRow 节点），
                  分隔线由它自己的 border-t 画在上面，三网延迟再从下面那条线开始。 */}
              {netRow}
              {/* 三网延迟：每条线路一行，数据来自 hub 的 ping 历史（详见 Latency.tsx）。
                  延迟档走自适应版式；详细档不带 adaptive、保持固定列原样（站长 2026-10-15 分档）。 */}
              <LatencyPanel node={node} lines={latencyLines} onOpen={onOpenLatency} adaptive />
            </>
          ) : (
            <>
              {/* 详细形态：网速、总量，加第三枚读数盒并排。第三枚上面一直是「剩余时间」，
                  下面一行写到期日。
                  速率与总量各按上下行分两行；配色与另外两档同一套灰。下面照旧挂三网延迟。
                  ★三枚**永远同一行**（站长 2026-10-14 定的形态）；让位规则在 index.css 的
                  [data-stats]：窄卡里到期图标隐藏、日期行去掉缩进，读数实在放不下时才在
                  「剩余｜280 天」的空格处折行（数字+单位整块不拆，见 ExpiryReading）。
                  逐宽判据：tools/verify_card_expiry_fit.mjs。 */}
              <div data-stats="" className="mt-4 grid gap-2">
                <InfoBox data-stat="speed">
                  <Stat icon={ArrowDown}>{m ? rate(m.net_rx) : "—"}</Stat>
                  <Stat icon={ArrowUp}>{m ? rate(m.net_tx) : "—"}</Stat>
                </InfoBox>
                <InfoBox data-stat="total">
                  <Stat icon={ArrowDown}>{bytes(node.total_rx, undefined, baseOf(node))}</Stat>
                  <Stat icon={ArrowUp}>{bytes(node.total_tx, undefined, baseOf(node))}</Stat>
                </InfoBox>
                <InfoBox data-stat="expiry">
                  <Stat icon={CalendarClock} wrap><ExpiryReading node={node} /></Stat>
                  {/* 备注不再重排这一排：第三枚读数盒下面**永远是到期日**（价格留在第二行右侧）。
                      日期行的缩进（对应图标宽度）由 CSS 给：窄卡里归零，见 index.css。 */}
                  {node.expires_at && (
                    <span data-stat-date="" className="block truncate pl-[18px] text-muted-foreground">{node.expires_at}</span>
                  )}
                </InfoBox>
              </div>
              <LatencyPanel node={node} lines={latencyLines} onOpen={onOpenLatency} />
            </>
          )}
        </>
      ) : (
        /* Never connected: nothing to plot, so the card stays short rather than
           padding out to match its neighbours. */
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
          还没有接入。在后台生成安装命令并执行一次。
        </p>
      )}
    </Card>
  )
}
