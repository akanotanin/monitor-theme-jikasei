import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react"

import {
  camera, clampLat, continentOf, globeCaption, globeNodes, globeProfile, graticule, inkWidthWith, landPaths, layoutLabels,
  links, prepareRings, regionRows, sweepLonAt, sweepOpacity, VIEW, wrapLon, type ContinentRow, type Placed, type Quality,
} from "@/lib/globe"
import { COARSE_WORLD_OUTLINES, WORLD_OUTLINES } from "@/lib/world"
import type { ContinentKey } from "@/lib/world"
import type { Node } from "@/lib/api"
import { flagWidth } from "@/lib/flags"

/**
 * 列表页顶部的「节点地球」：正射投影的一颗地球，小队每台一枚针、大机群一个地区一枚针，
 * 一条引线连到左右两摞标签上，旁边一条一条列着地区。整套是从上游复刻过来的，
 * 几何与排布在 `@/lib/globe` 里（那里的注释写了逐点比对的办法）。
 *
 * 这一层只管四件事：**什么时候重画**、**指针怎么转它**、**点哪里开哪台机器**、
 * **地区侧栏怎么筛**。数据（节点 → 针的落点）只在节点列表变了时算一次。
 *
 * 重画的节奏（这是它能不能在手机上呆着的关键，别随手改成每帧）：
 *   · 空闲时按档位的 `idleMs` 重画（medium 64ms ≈ 15fps，low 90ms ≈ 11fps），
 *     每帧只把经纬度往前推一点点，看起来是匀速自转，实际画的是 11~15 张/秒；
 *   · 拖拽时跟着指针事件走（指针多快就多快，一次事件一张）；
 *   · 钉住某个地区（点过侧栏）就**不再自转**，也不再重画 —— 扫掠经线随之停住，
 *     与上游一致（上游钉住后连空闲定时器都不重画）。
 *   · 滚出视口、标签页在后台、系统开了「减弱动态效果」，都停。
 *
 * 拖动只接管**横向**（`touch-action: pan-y`）：竖着划是滚页面。上游把整个地球的
 * 触摸手势全部吃掉（`touch-action: none`），在手机上等于在一块 280px 高的区域里
 * 划不动页面 —— 地球是拿来看的，不值得挡住滚动。
 */
/**
 * 标签的真实字宽（用户单位）：`canvas.measureText` 按 `.globe-label` 那一套字体量一次。
 *
 * 为什么要真量：上游那套「半角 5.05 / 全角 8.6」的估法**偏小一成**，而判「这行字放不放得下」
 * 是拿它算的 —— 估小了就把长名字留在原地，溢出的半句话被 SVG 的视口**直接裁掉**，
 * 页面上什么都不报。真量之后：
 * 放得下的不再截、放不下的截到真放得下，两侧都不再有「半个字」。
 *
 * 字体串与 index.css 的 `.globe-label` 必须一致（字号也在这里，改一处要改两处）。
 * 量不出来（老浏览器 / 没有 canvas）返回 null，调用方退回估法。
 */
const LABEL_FONT = '9.35px ui-monospace, SFMono-Regular, "IBM Plex Mono", monospace'
let labelCtx: CanvasRenderingContext2D | null | undefined
function measureLabel(text: string): number | null {
  if (labelCtx === undefined) {
    try {
      labelCtx = document.createElement("canvas").getContext("2d")
      if (labelCtx) labelCtx.font = LABEL_FONT
    } catch {
      labelCtx = null
    }
  }
  if (!labelCtx) return null
  return labelCtx.measureText(text).width
}

/** 初始机位（也是取消地区筛选时的回正目标）：与上游一致，东经 80°、北纬 30°。 */
const HOME_VIEW = { lon: 80, lat: 30 }

export function Globe({ nodes, zones, dark, continent, onContinent, region, onRegion, onOpen, onWarm }: {
  /** 当前分组里的节点（与概览卡片、下面的列表同一批）。 */
  nodes: Node[]
  /** 洲筛选条上的格子（App 从同一份 nodes 汇总好传下来，与地区列表同一口径）。 */
  zones: ContinentRow[]
  /** 深色模式：只影响扫掠经线的透明度。 */
  dark: boolean
  /** 选中的洲（null = 全部）；它会收窄地区列表、地球上的针与列表页的卡片。 */
  continent: ContinentKey | null
  onContinent: (key: ContinentKey | null) => void
  /** 选中的地区键（null = 全部）。 */
  region: string | null
  onRegion: (key: string | null) => void
  onOpen: (id: number) => void
  /** 指针已经落到某台机器上：提前把详情那块 chunk 取回来（见 App 的 warmDetail）。 */
  onWarm: () => void
}) {
  const narrow = useNarrow()
  // 圆盘渐变那个 id（见下面 <radialGradient> 的注释）：同页两颗地球不撞。
  const shadeId = `globe-shade-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`
  /**
   * ★ 窄屏（≤720px）**不再降档**。2026-10-07 站长看过手机上的 low 档之后说「地球太简陋了」——
   * 那一档只有 104 个点的粗岸线（一格 60° 的网、不画扫掠、不画引线），确实就是一张草图。
   * 现在跟桌面同档：detailed 岸线（79 环 / 1483 点，但每帧只投影**正面那一半**，约 500 点）、
   * 30° 经纬网、1 条扫掠、引线。代价是手机上每帧多做约 4 倍的点与路径字符串 ——
   * **真机若发烫或掉帧，回退就是下面那个开关改回 `true`（一行）**，别犹豫。
   */
  const NARROW_LOW_TIER = false
  const quality: Quality = narrow && NARROW_LOW_TIER ? "low" : "medium"
  const profile = useMemo(() => globeProfile(quality), [quality])
  const prep = useMemo(
    () => prepareRings(profile.land === "coarse" ? COARSE_WORLD_OUTLINES : WORLD_OUTLINES),
    [profile],
  )
  /**
   * ★roving tabindex（2026-11-21 三审）：整颗地球只占**一个** Tab 停靠点，针之间用
   *   方向键移动。原先每枚针都是 `tabIndex=0` —— 100 台机群要按 100 次 Tab 才能走到下面的
   *   列表/页脚，键盘用户等于被这颗地球堵住了（WCAG 2.4.3 的焦点顺序）。
   *   `activeIdx` 记住哪一枚持有 Tab 停靠点；节点集合变了就夹回范围内。
   */
  const [rawIdx, setActiveIdx] = useState(0)
  const points = useMemo(() => globeNodes(nodes), [nodes])
  // 节点集合变小后把索引夹回范围内 —— 在渲染期夹（不放进 effect：effect 里 setState 会多跑
  // 一轮渲染，lint 的 set-state-in-effect 也会拦）。
  const activeIdx = points.length === 0 ? 0 : Math.min(rawIdx, points.length - 1)
  const rowsAll = useMemo(() => regionRows(nodes), [nodes])
  // 选了洲就只把那一洲的地区行摆进列表（以洲筛选条上的选中态为准，与 App 的列表同一口径）。
  const rows = useMemo(
    () => (continent ? rowsAll.filter((row) => row.continent === continent) : rowsAll),
    [rowsAll, continent],
  )
  // 「全部」那一格的悬停说明：合计里有多少台认不出国家（不上地球与地区列表）——
  // 「全部 N」与地区分项合计对不上这件事，就在那里有一句明面上的说法。
  const unplaced = nodes.length - rowsAll.reduce((sum, row) => sum + row.count, 0)

  // 初始视角与上游一致：东经 80°、北纬 30°（亚洲那一面，机器最密的地方）。
  const [view, setView] = useState({ ...HOME_VIEW })
  // 点过侧栏的地区就钉住：不再自转（否则刚飞过去又转走了）。
  const [pinned, setPinned] = useState(false)
  // 悬停/聚焦地区行或地球上的针时，把对应的地区与针一起点亮（纯视觉联动，不改筛选）。
  // hover 与 focus 分开记，且带上来源（行 / 针）：鼠标划走不能把键盘焦点的高亮清掉；
  // 触屏不写 hover（见各 onPointerEnter 的 pointerType 判断，touch 只走 click/焦点）。
  const [hotHover, setHotHover] = useState<{ key: string; source: "row" | "pin" } | null>(null)
  const [hotFocus, setHotFocus] = useState<{ key: string; source: "row" | "pin" } | null>(null)
  const [dragging, setDragging] = useState(false)
  // 稳定回调：行/针卸载清理的 effect 只依赖 key 与这些回调（避免每次渲染重挂 effect）。
  const setHoverKey = useCallback((key: string, source: "row" | "pin", on: boolean) => {
    setHotHover((cur) => (on ? { key, source } : cur?.source === source && cur.key === key ? null : cur))
  }, [])
  const setFocusKey = useCallback((key: string, source: "row" | "pin", on: boolean) => {
    setHotFocus((cur) => (on ? { key, source } : cur?.source === source && cur.key === key ? null : cur))
  }, [])
  const pinHover = useCallback((key: string, on: boolean) => setHoverKey(key, "pin", on), [setHoverKey])
  const pinFocus = useCallback((key: string, on: boolean) => setFocusKey(key, "pin", on), [setFocusKey])
  const dropRowHot = useCallback((key: string) => {
    setHoverKey(key, "row", false)
    setFocusKey(key, "row", false)
  }, [setHoverKey, setFocusKey])
  const [inView, setInView] = useState(true)
  // 画布的实际像素尺寸：只用来算"两摞标签各自的文字还有多少余量"（见 viewBox 那段）。
  const [box, setBox] = useState<{ w: number; h: number } | null>(null)
  const reduced = useReducedMotion()
  // 标签左右侧的记忆：跨帧保留，圆心附近 ±18 的机器才不会左右闪。布局函数就地写它。
  const sides = useRef(new Map<string, "L" | "R">())
  const host = useRef<HTMLDivElement>(null)
  const drag = useRef<{
    id: number; x: number; y: number; lon: number; lat: number; moved: boolean
    /** pointerdown 那一刻压在谁身上（见 endDrag 的注释：click 的 target 不能再信）。 */
    pressed: number | null
  } | null>(null)

  useEffect(() => {
    const el = host.current
    if (!el || typeof ResizeObserver !== "function") return
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect()
      setBox({ w: r.width, h: r.height })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // 滚出视口就别再转了：列表很长时它一直在屏幕外空转，白烧 CPU。
  useEffect(() => {
    const el = host.current
    if (!el || typeof IntersectionObserver !== "function") return
    const io = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting), { rootMargin: "120px" })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  // 钉住要**跟着地区筛选一起失效**：地区被外部清掉（切分组、那台机器下线/改名、关掉地球开关）
  // 之后 `pinned` 还留着 true，地球就再也不自转，页面上也没有「已定位」的痕迹可看
  // （2026-11-06 审出来的）。这里不用 effect 去改 state，直接把它算进判据 —— 状态与画面同源。
  const held = pinned && region !== null
  const spinning = inView && !dragging && !held && !reduced

  useEffect(() => {
    if (!spinning) return
    let raf = 0
    let last = 0
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick)
      // 按档位的节奏重画，不是每帧：地球一转就要把整块岸线重算一遍。
      if (last && now - last < profile.idleMs) return
      // 后台标签页回来时 now-last 会很大：掐在 1 秒，免得地球"跳"过去一大截
      // （上游同此，1 秒 ≈ 7.5°）。
      const dt = last ? Math.min(1000, now - last) : profile.idleMs
      last = now
      setView((v) => ({ ...v, lon: wrapLon(v.lon + dt * 0.0075) }))
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [spinning, profile.idleMs])

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button) return
    // ★命中要在这里认下来，不能等 click：下面 `setPointerCapture` 之后，浏览器把 click 的
    // target 改写成"抓着指针的那个元素"（也就是这个容器），于是 `closest('[data-node]')`
    // 永远返回空 —— 点针开机器会静默失效（实测过一次，页面什么都不报）。
    // 用 locatePin：标签直接认、命中圆取最近圆心（近邻多针不再看 DOM 顺序）。
    drag.current = {
      id: e.pointerId, x: e.clientX, y: e.clientY, lon: view.lon, lat: view.lat, moved: false,
      pressed: locatePin(e.target, e.clientX, e.clientY),
    }
    setDragging(true)
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // 指针已经没了（触屏上很常见）：照常走后面的 move/up，不影响拖拽。
    }
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || e.pointerId !== d.id) return
    // ★指针已经不在按下的状态却还挂在拖动里（2026-11-21 三审）：`setPointerCapture` 失败时
    //   （触屏上很常见），手指在**容器外**松开既收不到 pointerup 也收不到 pointercancel，
    //   `drag.current` 与 `dragging` 就永远停在那里 —— `spinning = inView && !dragging && …`
    //   恒为 false，地球从此不再自转，没有任何路径能恢复。与 Chart.tsx 的平移同一套自愈。
    if ((e.buttons & 1) === 0) {
      drag.current = null
      setDragging(false)
      return
    }
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    // 3px 以内不算拖：手指点一下总要抖一两个像素，当成拖就成了"点不动"。
    if (!d.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return
    d.moved = true
    e.preventDefault()
    // 系数与上游同（0.48 度/像素横向、0.36 纵向）；纬度夹在 ±78。
    setView({ lon: wrapLon(d.lon - dx * 0.48), lat: clampLat(d.lat + dy * 0.36) })
  }

  /**
   * 收尾。`open` 为假是手势被浏览器接管（手机上竖着划滚页面走的是 pointercancel）——
   * 那一下绝不能当成"点了这台机器"。
   */
  const endDrag = (e: React.PointerEvent<HTMLDivElement>, open: boolean) => {
    const d = drag.current
    if (!d || e.pointerId !== d.id) return
    // 没拖（3px 以内）且按在一枚针上：这才是"点开那台机器"。
    if (open && !d.moved && d.pressed !== null) {
      onWarm()
      onOpen(d.pressed)
    }
    drag.current = null
    setDragging(false)
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      // 同上：没抓着就没什么可放的。
    }
  }

  const pick = (key: string | null, aim?: [number, number]) => {
    // 再点一次同一个地区、或点「全部」= 取消筛选并放它继续自转（上游同此）。
    // 取消时同时把地球放回初始机位（80°E 30°N）：视角刚被「飞过去」改过，只恢复自转
    // 不恢复朝向的话，点「全部」看起来像没回正（2026-12-25 反馈）。
    if (!key || key === region) {
      onRegion(null)
      setPinned(false)
      if (region !== null) setView({ ...HOME_VIEW })
      return
    }
    onRegion(key)
    if (aim) {
      setView({ lon: wrapLon(aim[0]), lat: clampLat(aim[1]) })
      setPinned(true)
    }
  }

  /** 「全部」那一格：洲与地区两层筛选一起清掉，回到整队。 */
  const pickAll = () => {
    onRegion(null)
    onContinent(null)
    setPinned(false)
    if (region !== null) setView({ ...HOME_VIEW })
  }

  /**
   * 洲筛选条上的一格：再点一次已选的洲 = 取消（与地区行同一套）。
   * 换洲 / 取消都把地区筛选一起收掉 —— 不然会出现「洲选了欧洲、地区还停在东京」；
   * 原先被钉住看东京时，视角也回到初始机位继续自转（与取消地区筛选同一口径）。
   */
  const pickZone = (key: ContinentKey) => {
    onContinent(continent === key ? null : key)
    onRegion(null)
    setPinned(false)
    if (region !== null) setView({ ...HOME_VIEW })
  }

  /**
   * 画布留白。★ 这不是装饰，是**防裁**：
   *
   * SVG 根元素的视口就是它的裁切框，`preserveAspectRatio="xMidYMid meet"` 只在
   * **容器比画布宽**（桌面那种 830px 宽的格子）时才会在两侧留下空白 —— 那时标签可以
   * 溢到 viewBox 外面去，上游正是靠这块空白吸收长名字的。窄屏（手机上 390 宽、画布
   * 460）是"按宽度贴合"的，两侧一个像素的空白都没有，于是比 126 个用户单位还长的名字
   * 会被直接裁掉 —— 屏幕上只看到半句话，页面什么都不会报。
   *
   * 所以这里量出容器实际比例、算出每侧还剩多少余量，不够就把 viewBox 往两边撑开
   * （最多各 140，再长宁可小一点也不能裁）。宽屏上算出来是负的 → 撑开 0，与上游逐像素相同。
   */
  // 真量函数：一次量不出来（老浏览器）就整个退回估法，别每帧都试。
  const measured = useMemo(() => {
    const probe = measureLabel("W")
    return probe === null ? undefined : (text: string) => measureLabel(text) as number
  }, [])
  const canvas = useMemo(() => {
    const plain = { pad: 0, room: Number.POSITIVE_INFINITY, viewBox: `0 0 ${VIEW.w} ${VIEW.h}` }
    if (!box || !points.length) return plain
    const ink = Math.max(0, ...points.map((p) => (p.bare
      ? inkWidthWith(measured, p.display)
      : Math.max(inkWidthWith(measured, `${p.display} · ${p.code}`), inkWidthWith(measured, `${p.code} · ${p.display}`)))))
    const scale = Math.min(box.w / VIEW.w, box.h / VIEW.h)
    // 一侧还剩多少余量（用户单位）：宽屏是"容器比画布宽"留下的空白，窄屏约等于 0。
    const room = (box.w / scale - VIEW.w) / 2
    // 撑开最多 36：再长宁可截字（见 labelMax），也不能让地球被挤小一圈 ——
    // 460 的画布撑到 532 已经让圆盘小 13%，再多就不是"复刻"那个地球了。
    // （123 = 两摞标签各自距画布边缘的距离，与 globe.ts 的 stack 同一组数。）
    const pad = Math.max(0, Math.min(36, ink + 6 - (123 + room)))
    return {
      pad,
      room,
      viewBox: pad ? `${-pad.toFixed(1)} 0 ${(VIEW.w + pad * 2).toFixed(1)} ${VIEW.h}` : `0 0 ${VIEW.w} ${VIEW.h}`,
    }
  }, [box, points, measured])
  /**
   * 两摞标签各自距画布边缘 123（见 globe.ts 的 stack），这一行长最多能有多宽 ——
   * ★ 是 `max(room, pad)`，**不是** `room + pad`（这里踩过一次，`clipped` 那条护栏当时
   * 因为正则写错静默失效，一直没报）：
   *
   *   · 容器比画布**高**（桌面）：缩放由高度定死，撑开 viewBox 只改坐标框、不改缩放，
   *     但两侧的余量会**正好少掉 pad** —— 撑开的 pad 是从余量里拿的，两者相加等于
   *     把同一段空白算两遍。可用的就是 `123 + room`。
   *   · 容器比画布**宽**（手机按宽度贴合）：`room = 0`，撑开的 pad 让整个画布（含标签）
   *     等比缩小，标签反而多出 pad 的余量 —— 可用的是 `123 + pad`。
   *
   * 取 max 两种情况都对；再用 -6 留一点墨迹余量（描边是 3，见 inkWidthWith）。
   */
  const labelMax = 123 + Math.max(canvas.room, canvas.pad) - 6

  /**
   * 命中圆半径：以**屏幕像素**保证 24px 的直径（WCAG 2.2 的硬线），再换算回 viewBox 单位。
   * 原先写死 r=9：1440 宽下只有 21px、390 手机只有 13.9px（实测），而且近邻多针
   * （东京/大阪 3px、伦敦/阿姆斯特丹 1px）重叠时点中谁由 DOM 顺序决定。
   * 命中判定也改成「最近圆心」——见 onPointerDown 里的 locatePin。
   */
  const svgScale = box
    ? Math.min(box.w / (VIEW.w + canvas.pad * 2), box.h / VIEW.h)
    : 0
  const hitR = svgScale > 0 ? Math.max(9, 12 / svgScale) : 9

  /**
   * 这一下点的是哪一台：标签文字直接认；否则在所有命中圆里取**圆心最近**的那枚
   * （距离落在命中半径内才算）。近邻针重叠时不再看 DOM 谁在上面。
   */
  const locatePin = (target: EventTarget | null, x: number, y: number): number | null => {
    const direct = (target as Element | null)?.closest?.("[data-node]") as Element | null
    if (direct?.classList?.contains("globe-label")) return Number(direct.getAttribute("data-node"))
    let best: Element | null = null
    let bestD = Infinity
    for (const c of host.current?.querySelectorAll("circle.hit") ?? []) {
      const r = c.getBoundingClientRect()
      const d = Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height / 2))
      if (d < bestD) {
        bestD = d
        best = c
      }
    }
    if (best) {
      const r = best.getBoundingClientRect()
      if (bestD <= Math.max(12, Math.min(r.width, r.height) / 2)) {
        return Number(best.getAttribute("data-node"))
      }
    }
    return direct ? Number(direct.getAttribute("data-node")) : null
  }

  // ★ 每一帧在这里算一遍：岸线（几百个点）、经纬网、标签堆叠、连线。
  // 这些函数都是纯的（标签左右侧的记忆那个 Map 由调用方持有），没有副作用。
  const cam = camera(view.lon, view.lat)
  const land = landPaths(cam, prep)
  const wires = graticule(cam, profile, profile.sweepCount ? sweepLonAt(Date.now()) : null)
  // ★ 这里读 ref 是有意的，也是这套排布必须的：那两个字是**跨帧记忆**——
  // 圆心附近 ±18 的机器（正在转到中缝上的那几台）如果每帧重新判左右，标签会在两摞之间
  // 来回跳。读它是幂等的：同一帧算多少次结果都一样，只是把"上一帧选的那一侧"记下来。
  // eslint-disable-next-line react/refs -- 跨帧记忆，见上
  const placed = layoutLabels(cam, points, sides.current, labelMax, VIEW.cx, measured)
  const arcs = links(placed, profile.linkMode)
  const aim = pinned && region ? rows.find((row) => row.region.key === region)?.aim : undefined
  const marker = aim ? cam.at(aim[0], aim[1]) : null
  // 当前朝向的可见 / 背面台数（多台地区按台数算）：给「全部 30 却只在地球上看到一部分」一个明面口径。
  // 选了洲：合计只数那一洲的针（其余洲的针仍画在球上、只是压暗）—— 侧栏收窄了，这里的合计
  // 跟着收窄才不会「两处对不上」。
  type Hot = { key: string; source: "row" | "pin" }
  const hotAlive = (h: Hot | null) => {
    if (!h) return false
    // 行挂在地区列表上；针挂在地球画布上（转到背面就不在 placed 里了）。
    return h.source === "row"
      ? rows.some((row) => row.region.key === h.key)
      : placed.some((p) => p.region.key === h.key)
  }
  const liveHover = hotHover && hotAlive(hotHover) ? hotHover : null
  const liveFocus = hotFocus && hotAlive(hotFocus) ? hotFocus : null
  // 来源元素被卸掉（地球自转把针转走、切分组让行消失）时由 HotCleanup / Pin 的卸载清理
  // 把状态收回，不在 effect 里同步 setState 重渲染；这里只做同一帧的派生兜底。
  const activeHot = liveHover ?? liveFocus
  const selectedKey = region && rows.some((row) => row.region.key === region) ? region : null
  // 行高亮：当前悬停/聚焦的地区；选中地区也保留高亮（原来由 focusRegion 回退负责）。
  const rowHotKey = activeHot?.key ?? selectedKey
  // 针高亮/淡出只认「当前真的在正面有针」的那一档；目标在背面时整颗地球保持原样，
  // 不能因为 data-hot-region 存在却找不到 hot 针而把所有可见针都压暗（2026-12-24 审）。
  const pinHotKey = rowHotKey && placed.some((p) => p.region.key === rowHotKey) ? rowHotKey : null
  let frontCount = 0
  let backCount = 0
  for (const p of points) {
    if (continent && continentOf(p.region) !== continent) continue
    if (cam.at(p.ll[0], p.ll[1])) frontCount += p.count
    else backCount += p.count
  }
  const globeTotal = frontCount + backCount

  return (
    <section className="globe-panel" aria-label="节点地球">
      <div
        ref={host}
        className="globe-atlas"
        data-drag={dragging ? "true" : "false"}
        data-hot-region={pinHotKey || undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => endDrag(e, true)}
        onPointerCancel={(e) => endDrag(e, false)}
        // ★捕获被系统收回时也要收尾（2026-11-21 三审）：手机上竖划让浏览器接管、或指针被
        //   别的元素抢走时，pointerup/cancel 都可能不来，只有这条一定会来。
        onLostPointerCapture={(e) => endDrag(e, false)}
      >
        {/* 地球是下面那张列表的另一种画法，不是唯一的入口。但从 2026-10-12 起它**键盘可达**：
            每一枚针的命中圆都是一枚真焦点（tabIndex + role=button + aria-label），Tab 走到
            哪枚、Enter/Space 就打开那台机器 —— 所以不再对整个 svg 说 aria-hidden，
            改为只把纯绘制件（标签文字、台数角标）标掉，语义全部落在针上。 */}
        {/* `--globe-shade` 把渐变 id 交给 CSS（见 index.css 里 .globe-disk 的注释）：CSS 的
            fill 会盖住 SVG 的呈现属性，所以光在 JSX 上写 fill 不够。 */}
        <svg
          viewBox={canvas.viewBox}
          preserveAspectRatio="xMidYMid meet"
          role="group"
          aria-label="节点地球"
          style={{ "--globe-shade": `url(#${shadeId})` } as React.CSSProperties}
        >
          <defs>
            {/* 圆盘里那层明暗：中心几乎透明、边上压到 `--globe-rim`（上游同一套停点）。
                id 用 `useId()` 而不是硬编码的 `globe-shade`：同页出现第二颗地球时会撞 id、
                后挂的那颗把前一颗的渐变抢走（2026-11-07 二审；Chart 的 clipPath 早就这么做）。 */}
            <radialGradient id={shadeId} cx="38%" cy="36%" r="68%">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.06" />
              <stop offset="70%" stopColor="currentColor" stopOpacity="0" />
              <stop offset="100%" stopColor="var(--globe-rim)" stopOpacity="1" />
            </radialGradient>
          </defs>
          <circle className="globe-ocean" cx={VIEW.cx} cy={VIEW.cy} r={VIEW.r} />
          <circle className="globe-disk" cx={VIEW.cx} cy={VIEW.cy} r={VIEW.r} fill={`url(#${shadeId})`} />
          {land.fill && <path className="globe-land" d={land.fill} />}
          {land.stroke && <path className="globe-coast" d={land.stroke} />}
          {wires.map((wire, i) => (
            <path
              key={i}
              className={wire.sweep >= 0 ? "globe-sweep" : "globe-wire"}
              d={wire.d}
              strokeWidth={wire.width}
              style={wire.sweep >= 0 ? { strokeOpacity: sweepOpacity(dark, wire.sweep) } : undefined}
            />
          ))}
          <line className="globe-base" x1={110} y1={VIEW.cy + VIEW.r + 16} x2={350} y2={VIEW.cy + VIEW.r + 16} />
          {arcs.map((arc, i) => (
            <path key={i} className="globe-link" d={arc.d} />
          ))}
          {placed.map((p, i) => (
            <Pin
              key={p.key}
              p={p}
              hitR={hitR}
              dim={!!continent && continentOf(p.region) !== continent}
              hot={pinHotKey === p.region.key}
              onHover={pinHover}
              onFocusHot={pinFocus}
              onOpen={onOpen}
              onWarm={onWarm}
              tabbable={i === Math.min(activeIdx, placed.length - 1)}
              onArrow={(to) => {
                const last = placed.length - 1
                const next =
                  to === "first" ? 0
                  : to === "last" ? last
                  : to === "next" ? Math.min(i + 1, last)
                  : Math.max(i - 1, 0)
                setActiveIdx(next)
                // 焦点跟过去：Pin 的命中圆带 data-index，直接按它找 DOM。
                const svg = host.current?.querySelector("svg")
                const el = svg?.querySelector<SVGCircleElement>(`circle.hit[data-index="${placed[next].index}"]`)
                el?.focus()
              }}
            />
          ))}
          {marker && (
            <g className="globe-selected">
              <circle className="globe-selected-ring" cx={marker.x} cy={marker.y} r={7} />
              <circle className="globe-selected-core" cx={marker.x} cy={marker.y} r={2.4} />
            </g>
          )}
          <text className="globe-caption" x={VIEW.cx} y={VIEW.cy + VIEW.r + 28} textAnchor="middle">
            {globeCaption(view.lon, view.lat, profile.key)}
          </text>
        </svg>
      </div>

      <aside className="globe-side">
        <div className="globe-side-head">
          <div className="globe-side-title">
            地区{pinned && region ? " · 已定位" : ""}
          </div>
          {globeTotal > 0 && (
            <span
              className="globe-side-hint"
              title={unplaced > 0 ? `按地球当前朝向统计（多台地区按台数算）；另有 ${unplaced} 台认不出国家，不上地球与地区列表` : "按地球当前朝向统计（多台地区按台数算）"}
            >
              {backCount > 0 ? `正面 ${frontCount} · 背面 ${backCount}` : `正面 ${frontCount}`}
            </span>
          )}
        </div>
        <div className="globe-zones" role="group" aria-label="按洲筛选">
          <button
            type="button"
            className="globe-zone globe-reg-all"
            data-zone="all"
            data-count={nodes.length}
            aria-pressed={!continent && !region}
            aria-label={`全部，${nodes.length} 台`}
            onClick={pickAll}
            title={unplaced > 0 ? `共 ${nodes.length} 台，其中 ${unplaced} 台认不出国家（不上地球与地区列表）` : `共 ${nodes.length} 台`}
          >
            <span>全部</span>
            <b>{nodes.length}</b>
          </button>
          {zones.map((zone) => (
            <button
              key={zone.key}
              type="button"
              className="globe-zone"
              data-zone={zone.key}
              data-count={zone.count}
              aria-pressed={continent === zone.key}
              aria-label={`${zone.label}，${zone.count} 台${zone.offline > 0 ? `，${zone.offline} 台离线` : ""}`}
              onClick={() => pickZone(zone.key)}
              title={`${zone.label} · ${zone.count} 台${zone.offline > 0 ? ` · ${zone.offline} 台离线` : ""}`}
            >
              {zone.label}
            </button>
          ))}
        </div>
        <div className="globe-rows">
          {rows.map((row) => (
            <button
              key={row.region.key}
              type="button"
              className="globe-reg"
              aria-pressed={region === row.region.key}
              data-hot={rowHotKey === row.region.key ? "1" : undefined}
              onClick={() => pick(row.region.key, row.aim)}
              // 触屏没有「悬停」：触摸起手先派 pointerenter，若不拦会在每次点按/起手滚动时
              // 闪一下「其余针全淡出」；hover 只留给鼠标与笔，触屏走 click / 焦点。
              onPointerEnter={(e) => { if (e.pointerType !== "touch") setHoverKey(row.region.key, "row", true) }}
              onPointerLeave={(e) => { if (e.pointerType !== "touch") setHoverKey(row.region.key, "row", false) }}
              onFocus={() => setFocusKey(row.region.key, "row", true)}
              onBlur={() => setFocusKey(row.region.key, "row", false)}
              title={row.offline > 0 ? `${row.count} 台 · ${row.offline} 台离线` : undefined}
            >
              {/* 行被卸掉（切分组 / 搜索筛掉）时清掉它留下的 hover/focus 热态。 */}
              <HotCleanup rowKey={row.region.key} onDrop={dropRowHot} />
              <span>
                <RegionFlag code={row.region.code} />
                {row.region.label}
              </span>
              <b>
                {row.count}
                {row.offline > 0 && <i className="globe-reg-dot" aria-hidden="true" />}
              </b>
            </button>
          ))}
        </div>
      </aside>
    </section>
  )
}

/**
 * 一枚针：引线 + 空心圆 + 标签，外加一枚透明的命中圆（半径 9，比 2.1 的针大多了，
 * 手指点得中）。标签的文字外侧对齐（左侧那一摞往左收 3px，右侧往右推 3px），
 * 所以它永远不会压到引线。
 *
 * 大机群时被行数上限省掉的行（见 globe.ts 的 MAX_LABEL_ROWS）只画针 —— 引线与标签
 * 都不画，针边上的台数角标照留：那一行字没了，但这枚针是哪里、有几台仍然读得出来。
 *
 * 命中圆同时是**键盘入口**（2026-10-12 的创意项）：tabIndex=0 + role=button + aria-label，
 * Tab 能停在上面、Enter/Space 打开（与鼠标点击同一落点）；聚焦或指针扫过先预热详情 chunk
 * （onWarm，与卡片「摸到就预热」同一套）。焦点圈画在 index.css 的 `.hit:focus-visible`。
 * 标签文字与台数角标标 aria-hidden：它们与命中圆的 aria-label 是同一份信息，别播两遍。
 */
/** 只做卸载清理的小组件：React 卸载时不会派发 onBlur / onPointerLeave，元素又可能
 *  因为自转 / 切分组被卸掉 —— 用空依赖 effect 的 cleanup 把母组件里的热态收回。 */
function HotCleanup({ rowKey, onDrop }: { rowKey: string; onDrop: (key: string) => void }) {
  useEffect(() => () => onDrop(rowKey), [rowKey, onDrop])
  return null
}

function Pin({ p, hitR, dim, hot, onHover, onFocusHot, onOpen, onWarm, tabbable, onArrow }: {
  p: Placed
  /** 命中圆半径（viewBox 单位）：按容器缩放换算，保证屏幕直径 ≥24px。 */
  hitR: number
  /** 选中的洲不是这枚针的洲：压暗（洲筛选的视觉回响；针仍可点、仍可聚焦）。 */
  dim?: boolean
  /** 地区列表悬停/选中或这枚针被悬停时点亮；非高亮的针在联动时压暗。 */
  hot?: boolean
  onHover?: (key: string, on: boolean) => void
  onFocusHot?: (key: string, on: boolean) => void
  onOpen: (id: number) => void
  onWarm: () => void
  /** roving tabindex：只有当前这一枚是 Tab 停靠点（见 Globe 里 activeIdx 的注释）。 */
  tabbable: boolean
  /** 方向键：把停靠点挪给相邻的针（Home/End 跳首尾）。 */
  onArrow: (key: "next" | "prev" | "first" | "last") => void
}) {
  const cx = p.px.toFixed(1)
  const cy = p.py.toFixed(1)
  // 这枚针被转到背面/被筛掉而卸载时，清理它自己的 hover/focus 状态（见 HotCleanup）。
  const regionKey = p.region.key
  useEffect(() => () => { onHover?.(regionKey, false); onFocusHot?.(regionKey, false) }, [regionKey, onHover, onFocusHot])
  return (
    <g
      className="globe-pin-group"
      data-hot={hot ? "1" : undefined}
      data-zone-dim={dim ? "1" : undefined}
      onPointerEnter={(e) => { if (e.pointerType !== "touch") onHover?.(regionKey, true) }}
      onPointerLeave={(e) => { if (e.pointerType !== "touch") onHover?.(regionKey, false) }}
    >
      {/* 悬停提示挂在**整组**上：悬到针、引线、标签哪儿都显示（文案只留这一份）。
          ★ 别挂进 <text> 里面 —— SVG 的 textContent 会把 <title> 的文本也串进来，
          按文本匹配标签的断言（「截成省略号」那类）会当场假红。 */}
      <title>{p.count > 1 ? `${p.region.label}：${p.count} 台（打开其中第一台）` : `打开 ${p.name}`}</title>
      {!p.hidden && (
        <path className="globe-stem" d={`M ${cx} ${cy} L ${p.lx.toFixed(1)} ${p.ly.toFixed(1)}`} />
      )}
      <circle className="globe-pin" cx={cx} cy={cy} r={2.1} />
      {/* 多台地区：针边上挂一个小小的台数（标签里也写着「地区 ×N」，两处都在，
          因为标签可能被挤掉、针本身也常常落在标签的另一头）。 */}
      {p.count > 1 && (
        <text className="globe-count" x={p.px + 4.5} y={p.py - 3.5} aria-hidden="true">
          {p.count}
        </text>
      )}
      {!p.hidden && (
        /* 这行名字本身也能点：点了打开它对应的那台机器（多台地区 = 打开其中第一台）。
           与命中圆共用一个事件路径 —— pointerdown 那一刻用 closest('[data-node]') 认下它是谁。 */
        <text className="globe-label" x={p.lx + (p.end ? -3 : 3)} y={p.ly + 3} textAnchor={p.end ? "end" : "start"} data-node={p.id} aria-hidden="true">
          {p.label}
        </text>
      )}
      <circle
        className="hit"
        cx={cx}
        cy={cy}
        r={hitR.toFixed(2)}
        fill="transparent"
        data-node={p.id}
        data-index={p.index}
        data-region={p.region.key}
        data-online={p.online ? "1" : "0"}
        data-count={p.count}
        tabIndex={tabbable ? 0 : -1}
        role="button"
        aria-label={p.count > 1 ? `${p.region.label}：${p.count} 台，打开其中第一台` : `打开 ${p.name}`}
        onFocus={() => { onWarm(); onFocusHot?.(regionKey, true) }}
        onBlur={() => onFocusHot?.(regionKey, false)}
        onPointerOver={onWarm}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault()
            onOpen(p.id)
            return
          }
          // ★roving tabindex 的方向键（2026-11-21 三审）：左右/上下在针之间移动，
          //   Home/End 跳首尾。移动后焦点也要跟过去（否则按了键、焦点圈不动）。
          const to =
            e.key === "ArrowRight" || e.key === "ArrowDown" ? "next" as const
            : e.key === "ArrowLeft" || e.key === "ArrowUp" ? "prev" as const
            : e.key === "Home" ? "first" as const
            : e.key === "End" ? "last" as const
            : null
          if (!to) return
          e.preventDefault()
          onArrow(to)
        }}
      />
    </g>
  )
}

/** 地区那一行的旗子：与卡片上那面是同一套文件（`public/flags/<CC>.svg`）。取不到就不占位。 */
function RegionFlag({ code }: { code: string }) {
  const [missing, setMissing] = useState(false)
  if (!code || missing) return null
  // 方旗 / 窄旗按 12px 高算宽（CH/VA 12×12、BE 13.85×12）；其余 16×12
  const w = flagWidth(code, 12)
  return (
    <img
      className="globe-reg-flag"
      src={`/flags/${code}.svg?v=4`}
      alt=""
      width={w !== undefined ? Math.round(w) : 16}
      height={12}
      loading="lazy"
      style={w !== undefined ? { width: w } : undefined}
      onError={() => setMissing(true)}
    />
  )
}

// ★模块顶层不要裸调 matchMedia（2026-11-21 三审）：没有它的环境（非浏览器预渲染、某些
//   嵌入式 WebView）会在**导入时**就抛，整块应用白屏。ChartTooltip 早就是这么写的
//   （`typeof matchMedia === "function" ? … : null`），两处口径要一致。
const NARROW = typeof matchMedia === "function" ? matchMedia("(max-width: 720px)") : null
const REDUCE = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null

function subscribe(query: MediaQueryList | null, notify: () => void) {
  if (!query) return () => {}
  query.addEventListener("change", notify)
  return () => query.removeEventListener("change", notify)
}

/**
 * 窄屏（≤720px）。★ 现在这个宽度**不再降档**（2026-10-07 站长看过手机上 low 档的效果、
 * 说「地球太简陋了」之后，组件顶部的 `NARROW_LOW_TIER` 已经改成 false）——这个钩子现在
 * 只用来在 quality 那一行表达「窄屏本来可以降档」：开关保持可读、回退是一行改回 true，
 * 免得后人以为那里漏了判断。上游在这个宽度上干脆不画地球；本主题照画，只是不为省电降档。
 */
function useNarrow(): boolean {
  return useSyncExternalStore((notify) => subscribe(NARROW, notify), () => NARROW?.matches ?? false, () => false)
}

/** 系统开了「减弱动态效果」就不自转（跟着系统设的改变，不是只在挂载时读一次）。 */
function useReducedMotion(): boolean {
  return useSyncExternalStore((notify) => subscribe(REDUCE, notify), () => REDUCE?.matches ?? false, () => false)
}
