// 详情页那六张资源图（网络速率 / TCP·UDP 连接 / 进程 / CPU / 内存 / 硬盘）的护栏 —— 它们从 recharts
// 换成了自绘 `TimeChart`（src/components/Chart.tsx），所以判据得落在「画出来的东西」上：
//   ① 六块面板各有一张 svg，且撑满面板高度（lg 起每排两张、一共三排）；② Y 轴刻度就是 quarters(top)（不是 recharts 挑的"整"数）；
//   ③ X 轴是真时间轴（标签是时刻，不是序号）；④ 断点照断：数据中间空一段，路径要断成两笔（不连桥）；
//   ⑤ 悬停出 tooltip（那枚自绘的，值带单位）。
//
// 跑法：
//   node tools/verify_detail_charts.mjs                      # 本机夹具（含一段空档）
//   node tools/verify_detail_charts.mjs http://127.0.0.1:5199 http://127.0.0.1:7980
//     第二个参数是上游 hub：静态走本机 dist、/api/* 转给真 hub，用**真数据**验一版新构建
//     （这时夹具那几条数值断言跳过，只留结构断言 + 出截图）。
import { existsSync, readFileSync, statSync, mkdirSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createServer, request } from 'node:http'
import { join, extname, normalize } from 'node:path'
// 期望值用**页面同一套函数**算（手写刻度是猜的：轴顶走的是 axisTop 的阶梯，
// 这台夹具的最大 CPU 16% 给出的是 0/4/8/12/16，不是 0/5/10/15/20）。
import { axisTop, quarters } from '../src/lib/format.ts'

const REAL = process.argv[2] || ''
const UPSTREAM = (process.argv[3] || '').replace(/\/$/, '')
const PORT = 5221
const BASE = REAL || `http://127.0.0.1:${PORT}`
const SHOTS = process.env.SHOT_DIR || 'shots/detail-charts'
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
mkdirSync(SHOTS, { recursive: true })

let passed = 0
let failed = 0
function check(what, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${detail ? ' — ' + detail : ''}`)
  if (ok) passed++
  else failed++
}

// ── 夹具：一台机器 + 一段 40 点的历史，**第 12~15 点是空的**（验「断点照断」） ──
const node = (id, name, group, country, os) => ({
  id, name, group, country, os, sort: id, online: true, public: true, country_pin: '', last_seen: 1790311292,
  kernel: '6.1.0', arch: 'x86_64', virt: 'kvm', cpu_name: 'AMD EPYC 7763', cpu_cores: 2, mem_total: 2147483648,
  swap_total: 0, disk_total: 42949672960, traffic_limit: 536870912000, traffic_mode: 'sum', billing_cycle: 'monthly',
  currency: 'CNY', price: 349, expires_at: '2027-07-21', expires_in: 299, month_start: '2026-09-21',
  traffic_reset_day: 21, day_rx: 2140585887, day_tx: 2191393745, month_rx: 4650258264, month_tx: 4351673970,
  total_rx: 5707805336, total_tx: 5203609923,
  metrics: { cpu: 13, load: [0, 0, 0], mem_used: 431800320, mem_total: 2147483648, swap_used: 0, swap_total: 0, disk_used: 1524510720, disk_total: 42949672960, net_rx: 867, net_tx: 465, procs: 75, tcp: 16, udp: 3, uptime: 318521, month_rx: 4650258264, month_tx: 4351673970, total_rx: 5707805336, total_tx: 5203609923 },
})
const NODES = { nodes: [node(1, '东京一号', '东京', 'JP', 'Debian GNU/Linux 12 (bookworm)')] }
const START = 1790300000
// 响应形状：真 hub（2026-10-09 实测）**五个键每次都带齐** —— 不管 `series` 要哪一半，
// 没要的那半是**空数组**（`series=ping` 回 `{metrics: [], ping: […], probes, loss}`）。
// 老桩只回一半的键（ping 响应没有 metrics），把「延迟 → 资源」切回的那一帧炸成整页卸载
// （见下面三；`partialShape` 就是用来复现那个形状的回归哨兵）。
let partialShape = false
const METRICS = {
  metrics: Array.from({ length: 40 }, (_, i) => {
    const gap = i >= 12 && i <= 15            // 这一段「agent 没上报」
    return {
      ts: START + i * 300,
      cpu: gap ? null : 4 + (i % 7) * 2,      // 4~16 → axisTop(16,4,10,100) = 20
      mem_used: gap ? null : 400_000_000 + i * 5_000_000,
      disk_used: gap ? null : 1_500_000_000 + i * 1_000_000,
      net_rx: gap ? null : 300 + i * 10,
      net_tx: gap ? null : 200 + i * 8,
      tcp: gap ? null : 8 + (i % 2),          // 8~9 → axisTop(9,4,10) = 10、补到 4 的倍数 = 12（刻度 0/3/6/9/12）
      udp: gap ? null : 2 + (i % 3),          // 2~4（与 tcp 同轴，两条线各自画得出来）
      procs: gap ? null : 60 + (i % 5) * 2,   // 60~68 → axisTop = 80、已是 4 的倍数（刻度 0/20/40/60/80）
    }
  }),
}

// 延迟页签要一段 ping 历史（一条线路，带区间与丢包）
const PING = {
  ping: Array.from({ length: 40 }, (_, i) => ({
    task_id: 1,
    ts: START + i * 300,
    latency: 30 + (i % 5) * 3,
    band: [28 + (i % 5) * 3, 34 + (i % 5) * 3],
    loss: 0,
  })),
  probes: { 1: '北京电信' },
  loss: { 1: 0.4 },
}

const serveFile = (res, path) => {
  const file = join('dist', normalize(path === '/' ? '/index.html' : path).replace(/^(\.\.[/\\])+/, ''))
  if (!existsSync(file) || statSync(file).isDirectory()) { res.writeHead(200, { 'Content-Type': TYPES['.html'] }); return res.end(readFileSync('dist/index.html')) }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
  res.end(readFileSync(file))
}
const server = createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
  const path = url.pathname
  // 判 `series=metrics` 必须带上查询串 —— 只看 pathname 的话永远不匹配，夹具会静默回一份空历史，
  // 表现就是「详情页说这段时间没有历史数据」（第一版就踩了这个）。
  const full = url.pathname + url.search
  if (path.startsWith('/api/')) {
    if (UPSTREAM) {
      const up = new URL(UPSTREAM + path + new URL(req.url, 'http://x').search)
      const proxied = request(up, { method: req.method, headers: { host: up.host, accept: req.headers.accept || '*/*' } }, (r) => {
        res.writeHead(r.statusCode || 502, { 'Content-Type': r.headers['content-type'] || 'application/json', 'Cache-Control': 'no-store' })
        r.pipe(res)
      })
      proxied.on('error', (e) => { res.writeHead(502, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: String(e) })) })
      return req.pipe(proxied)
    }
    const body = path === '/api/me' ? { authed: false, github: false, public_page: true, site: BASE, site_name: '图表' }
      : path === '/api/nodes' ? NODES
        : path.endsWith('/config') ? { listTop: 'both', cardStyle: 'detailed', remarkPlacement: 'both', pingLines: '' }
          : path.includes('/metrics') ? (full.includes('series=metrics')
              ? (partialShape ? METRICS : { ...METRICS, ping: [], probes: {}, loss: {} })
              : full.includes('series=ping')
                ? (partialShape ? PING : { ...PING, metrics: [] })
                : { metrics: [], ping: [], probes: {}, loss: {} })
            : {}
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    return res.end(JSON.stringify(body))
  }
  serveFile(res, path)
})
if (!REAL) await new Promise((r) => server.listen(PORT, '127.0.0.1', r))

const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome'].find((p) => existsSync(p)) || 'chrome'
const dbgPort = 9960 + Math.floor(Math.random() * 15)
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${dbgPort}`, '--remote-allow-origins=*', '--no-first-run',
  '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', '--window-size=1000,1200', '--force-device-scale-factor=2',
  '--user-data-dir=' + (process.env.TEMP || '/tmp') + '/charts-' + dbgPort + '-' + Date.now(), 'about:blank'], { stdio: 'ignore' })
let wsUrl = null
for (let i = 0; i < 120 && !wsUrl; i++) {
  try { wsUrl = (await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json()).find((t) => t.type === 'page')?.webSocketDebuggerUrl } catch { }
  if (!wsUrl) await sleep(250)
}
if (!wsUrl) throw new Error('Chrome 起不来')
let id = 0
const pending = new Map()
const ws = new WebSocket(wsUrl)
await new Promise((r) => { ws.onopen = r })
const send = (m, p = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method: m, params: p })) })
const errors = []
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params?.exceptionDetails?.exception?.description || '异常')
}
const js = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value
await send('Runtime.enable'); await send('Page.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 1200, deviceScaleFactor: 2, mobile: false })

// 每一块面板量：标题、svg 尺寸、Y 轴刻度文字、X 轴刻度文字、面积/折线路径、路径里的断笔数
const PROBE = `(() => {
  const panels = [...document.querySelectorAll('h4')].filter((h) => /^(CPU|内存|网络速率|硬盘|TCP|进程)/.test(h.textContent || ''))
  return JSON.stringify(panels.map((h) => {
    const box = h.parentElement
    const svg = box.querySelector('svg')
    const texts = svg ? [...svg.querySelectorAll('text')] : []
    const ys = texts.filter((t) => t.getAttribute('text-anchor') === 'end').map((t) => t.textContent)
    const xs = texts.filter((t) => t.getAttribute('text-anchor') === 'middle').map((t) => t.textContent)
    const paths = svg ? [...svg.querySelectorAll('path')] : []
    const rect = svg ? svg.getBoundingClientRect() : null
    const chartBox = box.querySelector('div')
    return {
      title: (h.textContent || '').slice(0, 14),
      chartH: chartBox ? Math.round(chartBox.getBoundingClientRect().height) : 0,
      svg: rect ? { w: Math.round(rect.width), h: Math.round(rect.height) } : null,
      ariaLabel: svg ? svg.getAttribute('aria-label') : null,
      ys, xs,
      area: paths.filter((p) => getComputedStyle(p).fill !== 'none').length,
      line: paths.filter((p) => getComputedStyle(p).stroke !== 'none' && p.getAttribute('stroke-width')).length,
      breaks: paths.map((p) => ((p.getAttribute('d') || '').match(/M/g) || []).length),
      colors: paths.map((p) => getComputedStyle(p).fill !== 'none' ? getComputedStyle(p).fill : getComputedStyle(p).stroke),
    }
  }))
})()`

async function open(url) {
  await send('Page.navigate', { url })
  await sleep(1500)
  await send('Page.navigate', { url })
  // 轮询到五块面板真的画出来为止：经隧道取真 hub 的历史指标要两三秒，写死等待会偶发量到空页
  // （第一版就因为这个假 FAIL 过一次）。
  // ★（2026-10-16）上游模式实测会偶发超过 16 秒（隧道拥塞时单请求就有 ~2 秒，页面要连发好几个）——
  //   窗口放宽到 30 秒；超时仍空时打一行页面文字摘要，一眼知道是「慢」还是「页面进了错误态」。
  let charts = []
  for (let i = 0; i < 75; i++) {
    await sleep(400)
    charts = JSON.parse(await js(PROBE))
    // 等曲线真的画出来（只有坐标轴、还没有数据时截图会拍到一片空白 —— 第一版就拍到过）。
    if (charts.length === 5 && charts.every((c) => c.svg && (c.area > 0 || c.line > 0))) break
  }
  if (charts.length < 5) {
    const hint = await js(`(() => { const el = document.querySelector('main'); return el ? el.innerText.slice(0, 120).replace(/\\s+/g, ' ') : '(没有 main)' })()`)
    console.log(`   ⚠ 只读到 ${charts.length} 块图；页面文字开头：${JSON.stringify(String(hint))}`)
  }
  return charts
}
async function shot(name, selector) {
  // 拍一块区域：给了 selector 就拍它，没给就拍「五张资源图那一块」。
  // ★captureBeyondViewport 在无头 + --disable-gpu 下不可靠：超出视口的部分会拍到空白，
  //   看着像「图表根本没渲染」（第一版两张对比图就是这么废掉的）。所以得**先把要拍的这块
  //   整体滚进视口**再拍。
  // ★（2026-10-16）原来只把 `main` 居中——main 比视口高，块底（硬盘面板下半截）落在视口外，
  //   截图尾部近 90px 拍成一片白（还一度被当成「硬盘面板没画出来」）。现在改成：先按页面坐标
  //   算好这块的区域，再用 `scrollTo` 把这整块送到视口里（块比视口矮才成立；本块 1012 < 1200）。
  const target = selector ? JSON.stringify(selector) : `'main'`
  const clip = await js(`(() => {
    if (${selector ? 'true' : 'false'}) {
      const el = document.querySelector(${target})
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: Math.max(0, Math.round(r.x - 6)), y: Math.round(r.y + scrollY - 6), width: Math.round(r.width + 12), height: Math.round(r.height + 12), scale: 2 }
    }
    const els = [...document.querySelectorAll('h4')].filter((h) => /^(CPU|内存|网络速率|硬盘|TCP)/.test(h.textContent || ''))
    if (els.length < 5) return null
    const first = els[0].getBoundingClientRect()
    const last = els[els.length - 1].parentElement.getBoundingClientRect()
    return { x: Math.max(0, Math.round(first.x - 6)), y: Math.round(first.y + scrollY - 6), width: Math.round(first.width + 12), height: Math.round(last.bottom - first.top + 12), scale: 2 }
  })()`)
  if (!clip) {
    console.log(`   （${name}：没找到要拍的区域，跳过）`)
    return
  }
  await js(`window.scrollTo(0, Math.max(0, ${clip.y} - 4))`)
  await sleep(350)
  const r = await send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: false })
  writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(r.result.data, 'base64'))
  console.log(`   已拍 ${SHOTS}/${name}.png（${clip.width}×${clip.height}）`)
}

console.log(`\n详情页五张资源图（${REAL ? '真站' : UPSTREAM ? `本机 dist + 上游 ${UPSTREAM}` : '本机夹具'}）:`)
const charts = await open(`${BASE}/node/1`)
// ★2026-10-16 站长定稿的次序（与同族主题同步）：网络速率与 TCP / UDP 连接打头（在 CPU 之前）；
// ★2026-10-30 与同族主题同轮：进程卡加在 CPU 之前（六块）。
const PANELS = ['网络速率', 'TCP / UDP', '进程', 'CPU', '内存', '硬盘']
check('六块面板都在、且次序＝网络速率 / TCP / UDP 连接 / 进程 / CPU / 内存 / 硬盘',
  charts.length === 6 && PANELS.every((t, i) => (charts[i]?.title || '').startsWith(t)),
  JSON.stringify(charts.map((c) => c.title)))
check('每块都有一张 svg，且撑满图表容器（h-40 = 160）',
  charts.length === 6 && charts.every((c) => c.svg && Math.abs(c.svg.h - c.chartH) <= 2 && c.chartH === 160),
  JSON.stringify(charts.map((c) => `${c.title} svg ${c.svg?.w}×${c.svg?.h} / 容器 ${c.chartH}`)))

// ★2026-10-30 站长要求（与同族主题同轮）：资源区**每排两张、一共三排**。
//   窄屏（本文件默认 1000 视口）是一列，所以换到 lg 那一档量一次几何：
//   同一排两块 y 相同、x 不同、等宽；六块正好三排。
await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1200, deviceScaleFactor: 2, mobile: false })
await sleep(400)
const gridBoxes = JSON.parse(await js(`(() => {
  const hs = [...document.querySelectorAll('h4')].filter((h) => /^(CPU|内存|网络速率|硬盘|TCP|进程)/.test(h.textContent || ''))
  return JSON.stringify(hs.map((h) => { const b = h.parentElement.getBoundingClientRect(); return { t: (h.textContent || '').slice(0, 5), x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width) } }))
})()`) ?? '[]')
await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 1200, deviceScaleFactor: 2, mobile: false })
await sleep(350)
{
  const rowKeys = [...new Set(gridBoxes.map((b) => b.y))]
  check('★ 资源区 2×3：lg 下每排两张、一共三排（1400 视口实测）',
    gridBoxes.length === 6 && rowKeys.length === 3 && rowKeys.every((y) => gridBoxes.filter((b) => b.y === y).length === 2),
    JSON.stringify(gridBoxes.map((b) => `${b.t}@${b.x},${b.y}`)))
  check('★ 同一排两块等宽、左右并排（x 差 > 40px）',
    rowKeys.length === 3 && rowKeys.every((y) => {
      const r = gridBoxes.filter((b) => b.y === y)
      return r.length === 2 && Math.abs(r[0].w - r[1].w) <= 2 && Math.abs(r[0].x - r[1].x) > 40
    }),
    JSON.stringify(gridBoxes.map((b) => `${b.t} x${b.x} w${b.w}`)))
}
check('每张 svg 都带 aria-label（读屏知道画的是什么）', charts.every((c) => !!c.ariaLabel), JSON.stringify(charts.map((c) => c.ariaLabel)))
check('Y 轴 5 条刻度、X 轴有时刻标签',
  charts.every((c) => c.ys.length === 5 && c.xs.length >= 3),
  JSON.stringify(charts.map((c) => `${c.title} y=${c.ys.length} x=${c.xs.length}`)))
check('X 轴标签是时刻（HH:MM），不是序号', charts.every((c) => c.xs.every((s) => /^\d{2}:\d{2}$/.test(s))), JSON.stringify(charts[0]?.xs))
check('面积图有线下面的填充（CPU / 内存 / 硬盘；断点会把它切成两块），折线图没有（网络速率 / TCP / UDP / 进程）',
  charts[3]?.area >= 1 && charts[4]?.area >= 1 && charts[5]?.area >= 1 && charts[0]?.area === 0 && charts[1]?.area === 0 && charts[2]?.area === 0,
  JSON.stringify(charts.map((c) => `${c.title} 面积 ${c.area}`)))
check('网络速率是两条折线（下行 / 上行）', charts[0]?.line === 2, `line=${charts[0]?.line}`)
// ★2026-10-16 站长要求（与同族主题同步）：TCP / UDP 两条折线，且是两种不同颜色。
check('★ TCP / UDP 连接面板：两条折线、两种不同颜色',
  charts[1]?.line === 2 && new Set(charts[1]?.colors ?? []).size === 2,
  JSON.stringify({ 线数: charts[1]?.line, 颜色: charts[1]?.colors }))
// 断笔数要按**数据里到底有没有空档**来判：夹具中间挖了一段（第 12~15 点），
// 真 hub 的历史是连续的 —— 拿「必须 ≥2 笔」去卡真数据，是我判据写错了（第一版就错在这里）。
const gaps = METRICS.metrics.filter((m) => m.cpu === null).length
if (!REAL && !UPSTREAM) {
  check(`★断点照断：夹具里挖了 ${gaps} 个空点，路径要断成两笔（不连桥）`,
    charts.every((c) => c.breaks.some((n) => n >= 2)),
    JSON.stringify(charts.map((c) => `${c.title} 断笔 ${c.breaks.join(',')}`)))
} else {
  // ★（2026-10-16 审出）原判据「每条线都 ≥1 笔」对「多余断笔」本来也抓不到（非空路径都 ≥1），
  //   又会把老 hub（历史桶没有 tcp/udp 两列）下连接数面板的**留白**当假红。
  //   改为：必有数据的几块都画出了线；连接数 / 进程那两块缺列时允许留白
  //   （老 hub 的历史桶没有 `tcp / udp / procs` 三列）。
  check('真数据：该有数据的面板都画出了线（连接数 / 进程面板缺列时留白，不算断）',
    [0, 3, 4, 5].every((i) => (charts[i]?.breaks ?? []).some((n) => n >= 1)),
    JSON.stringify(charts.map((c) => `${c.title} 断笔 ${c.breaks.join(',')}`)))
}

if (!REAL && !UPSTREAM) {
  const maxCpu = Math.max(...METRICS.metrics.map((m) => m.cpu ?? 0))
  const cpuTicks = quarters(axisTop(maxCpu, 4, 10, 100)).map((v) => `${v}%`)
  check(`CPU 的 Y 轴刻度就是 quarters(axisTop(max))（${cpuTicks.join(' / ')}）`,
    JSON.stringify(charts[3]?.ys) === JSON.stringify(cpuTicks), JSON.stringify(charts[3]?.ys))
  check('网络速率的 Y 轴带 /s 单位', (charts[0]?.ys ?? []).every((s) => s.endsWith('/s')), JSON.stringify(charts[0]?.ys))
  check('内存 / 硬盘的 Y 轴按字节印',
    (charts[4]?.ys ?? []).every((s) => /B$/.test(s)) && (charts[5]?.ys ?? []).every((s) => /B$/.test(s)),
    JSON.stringify({ 内存: charts[4]?.ys, 硬盘: charts[5]?.ys }))
  const maxConn = Math.max(...METRICS.metrics.map((m) => Math.max(m.tcp ?? 0, m.udp ?? 0)))
  // ★与页面同式（2026-10-16）：轴顶补到 4 的倍数 —— axisTop 会给 6 / 10 / 30 这类，
  //   quarters 就带 x.5；夹具峰值 9 正是那个坑（axisTop = 10 → 补到 12）。页面若漏补，这里必红。
  const connTop = axisTop(maxConn, 4, 10)
  const connTicks = quarters(connTop + ((4 - (connTop % 4)) % 4)).map(String)
  check(`TCP / UDP 的 Y 轴刻度就是 quarters(轴顶补整)（${connTicks.join(' / ')}）、纯整数无单位`,
    JSON.stringify(charts[1]?.ys) === JSON.stringify(connTicks) && connTicks.every((s) => /^\d+$/.test(s)),
    JSON.stringify(charts[1]?.ys))
  // ★2026-10-30（与同族主题同轮）：进程面板与连接数同一个计数口径 —— 轴顶补到 4 的倍数。
  const maxProc = Math.max(...METRICS.metrics.map((m) => m.procs ?? 0))
  const procTop = axisTop(maxProc, 4, 10)
  const procTicks = quarters(procTop + ((4 - (procTop % 4)) % 4)).map(String)
  check(`进程的 Y 轴刻度就是 quarters(轴顶补整)（${procTicks.join(' / ')}）、纯整数无单位`,
    JSON.stringify(charts[2]?.ys) === JSON.stringify(procTicks) && procTicks.every((s) => /^\d+$/.test(s)),
    JSON.stringify({ 实测: charts[2]?.ys, 期望: procTicks }))
}

// 悬停：鼠标落到 CPU 那块绘图区中间，应该出一枚 tooltip（时间戳 + CPU + 带 % 的值）
await js(`(() => {
  const h = [...document.querySelectorAll('h4')].find((x) => /^CPU/.test(x.textContent || ''))
  const rect = h.parentElement.querySelector('svg rect[fill="transparent"]')
  if (!rect) return null
  const r = rect.getBoundingClientRect()
  const ev = (type) => rect.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }))
  ev('mousemove')
  return JSON.stringify({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width) })
})()`)
await sleep(250)
const tip = await js(`(() => { const el = [...document.querySelectorAll('div')].find((d) => /CPU/.test(d.textContent || '') && d.className.includes('pointer-events-none') && d.className.includes('rounded-lg')); return el ? el.textContent : null })()`)
check('悬停出 tooltip：带时间戳 + 系列名 + 带单位的值', !!tip && /CPU/.test(tip) && /%/.test(tip), JSON.stringify(tip))

// ★2026-10-16（与同族主题同步）：TCP / UDP 面板的悬停 tooltip —— 两条线的名字（TCP / UDP）都该在。
await js(`(() => {
  const h = [...document.querySelectorAll('h4')].find((x) => /^TCP/.test(x.textContent || ''))
  h.scrollIntoView({ block: 'center' })
  const rect = h.parentElement.querySelector('svg rect[fill="transparent"]')
  const r = rect.getBoundingClientRect()
  rect.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }))
  return true
})()`)
await sleep(250)
const tipConn = await js(`(() => { const el = [...document.querySelectorAll('div')].find((d) => /TCP/.test(d.textContent || '') && d.className.includes('pointer-events-none') && d.className.includes('rounded-lg')); return el ? el.textContent : null })()`)
// ★（2026-10-16 审出）老 hub（历史桶没有 tcp/udp 两列）上面板本就留白、tooltip 不渲染 ——
//   只有面板画出了线才要求悬停出两条线的名字，留白时跳过。
if ((charts[1]?.breaks ?? []).some((n) => n >= 1)) {
  check('★ TCP / UDP 面板悬停出 tooltip：两条线的名字都在（TCP / UDP）', !!tipConn && /TCP/.test(tipConn) && /UDP/.test(tipConn), JSON.stringify(tipConn))
} else {
  console.log('SKIP  ★ TCP / UDP 面板 tooltip（这台 hub 的历史桶没有连接数列，面板留白）')
}
// 还原机位：接下来那组用例量的是 CPU 那块绘图区，别把它留在屏幕外。
await js(`(() => { const h = [...document.querySelectorAll('h4')].find((x) => /^CPU/.test(x.textContent || '')); h && h.scrollIntoView({ block: 'center' }); return true })()`)
await sleep(200)

// 卡片要**跟着鼠标走**（原来钉在图表顶端）：同一列上下各停一次，卡片纵向位置得跟着变，
// 而且始终夹在绘图区里（上下都不越界）。
// ★两次悬停之间必须**等一帧**：React 的状态更新是异步的，派发完立刻量会量到上一帧的位置
//   （第一版就是这么误判成「没跟着走」的）。
const hoverAt = async (fy) => {
  await js(`(() => {
    const h = [...document.querySelectorAll('h4')].find((x) => /^CPU/.test(x.textContent || ''))
    const rect = h.parentElement.querySelector('svg rect[fill="transparent"]')
    const r = rect.getBoundingClientRect()
    rect.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: r.x + r.width / 2, clientY: r.y + r.height * ${fy} }))
    return true
  })()`)
  await sleep(180)
  return JSON.parse(await js(`(() => {
    const h = [...document.querySelectorAll('h4')].find((x) => /^CPU/.test(x.textContent || ''))
    const r = h.parentElement.querySelector('svg rect[fill="transparent"]').getBoundingClientRect()
    const card = [...document.querySelectorAll('div')].find((d) => /CPU/.test(d.textContent || '') && (d.className || '').includes('rounded-lg'))
    const b = card ? card.getBoundingClientRect() : null
    return JSON.stringify({ plotH: Math.round(r.height), nearY: Math.round(r.height * ${fy}),
      top: b ? Math.round(b.top - r.top) : null, bottom: b ? Math.round(b.bottom - r.top) : null })
  })()`))
}
const up = await hoverAt(0.15)
const down = await hoverAt(0.85)
check('鼠标停在上半 / 下半，卡片纵向位置跟着变（不再是钉在顶端）',
  // ★别写 `!!up.top`：夹到顶端时 top 正好是 0，会被当成「没有值」——第一版就这么误判过。
  up.top !== null && down.top !== null && down.top - up.top > 20,
  `上半 y=${up.nearY} → 卡片 top=${up.top}；下半 y=${down.nearY} → 卡片 top=${down.top}`)
check('卡片始终夹在绘图区里（上下都没越界）',
  up.top >= -2 && down.bottom <= down.plotH + 2,
  `上半 top=${up.top}；下半 bottom=${down.bottom} / 绘图区 ${down.plotH}`)
check('没有控制台异常', errors.length === 0, errors.slice(0, 2).join(' | '))

// ── 信息项：连接数（TCP / UDP **合成一格**，2026-10-15 站长在同族主题要求、2026-10-16 本仓同步；
//    写法照「内存 / 硬盘」）与次序（★2026-10-16 站长要求：系统 → 架构 → TCP / UDP 连接打头，
//    三格是机器的「身份」）──
{
  const facts = JSON.parse(await js(`JSON.stringify(Object.fromEntries([...document.querySelectorAll('dt')].map((d) => [d.textContent.trim(), d.nextElementSibling ? d.nextElementSibling.textContent.trim() : null])))`) ?? '{}')
  // 离线机器 metrics 为 null、连接数那格隐身（真实页也是 6 格），这时只要求前两格。
  {
    const labels = JSON.parse(await js(`JSON.stringify([...document.querySelectorAll('dt')].map((d) => d.textContent.trim()))`) ?? '[]')
    const want = facts['TCP / UDP 连接'] === undefined ? ['系统', '架构'] : ['系统', '架构', 'TCP / UDP 连接']
    check('★ 信息项次序：前三格＝系统 → 架构 →（有连接数时）TCP / UDP 连接',
      want.every((l, i) => labels[i] === l),
      JSON.stringify(labels.slice(0, 4)))
  }
  // ★（2026-10-16 审出）「16 / 3」是夹具的值：真站（REAL）与上游模式（UPSTREAM）都只断形状，
  //   原来只挡了 REAL，UPSTREAM 会拿真数据撞夹具值假红。
  if (REAL || UPSTREAM) {
    check('★ 信息项带「TCP / UDP 连接」一格（真站只断形状：两个纯数字用 / 隔开）',
      /^\d+ \/ \d+$/.test(facts['TCP / UDP 连接'] ?? '') && facts['TCP 连接'] === undefined && facts['UDP 连接'] === undefined,
      JSON.stringify({ 合并格: facts['TCP / UDP 连接'], 旧TCP: facts['TCP 连接'], 旧UDP: facts['UDP 连接'] }))
  } else {
    check('★ 信息项「TCP / UDP 连接」= hub 上报的 16 / 3', facts['TCP / UDP 连接'] === '16 / 3', JSON.stringify(facts['TCP / UDP 连接']))
  }
  check('★ 不再有独立的「TCP 连接」「UDP 连接」两格（合成之后就该只剩一格）',
    facts['TCP 连接'] === undefined && facts['UDP 连接'] === undefined,
    JSON.stringify({ TCP: facts['TCP 连接'], UDP: facts['UDP 连接'] }))
  // ★2026-10-30 站长要求：「在线时间 / 价格 / 到期」从「经典 / 延迟」两档右上角那枚 ⓘ 浮层搬到这一页，
  //   收在信息格的第三行（与同族主题那九格同一条栅格）。
  {
    const labels = JSON.parse(await js(`JSON.stringify([...document.querySelectorAll('dt')].map((d) => d.textContent.trim()))`) ?? '[]')
    check('★ 信息项收尾三格＝在线时间 → 价格 → 到期（浮层撤掉后它们只在这里）',
      JSON.stringify(labels.slice(-3)) === JSON.stringify(['在线时间', '价格', '到期']),
      JSON.stringify(labels))
    if (!REAL && !UPSTREAM) {
      check('★ 价格 ＝ ¥349.00 / 月付（夹具 monthly 349 CNY）', facts['价格'] === '¥349.00 / 月付', String(facts['价格']))
      check('★ 到期 ＝ 剩余 299 天（hub 下发的 expires_in，不按访客时钟算）', facts['到期'] === '剩余 299 天', String(facts['到期']))
    } else {
      check('★ 价格 / 到期都是非空文本（真站只断形状）', !!facts['价格'] && !!facts['到期'],
        JSON.stringify({ 价格: facts['价格'], 到期: facts['到期'] }))
    }
  }
}
// 真站那轮也出图：同一台机器、同一时刻，改前改后各拍一张才能比。
await shot(REAL ? 'live-detail-charts' : 'detail-charts')

// ── 二、延迟页签：拖线平移 + 滚轮纵缩（左键拖着线走 + 滚轮调 Y 范围 + 一枚「重置」/ 双击复位） ──
// ★（2026-10-16 审出，与同族主题同步）门控补上 UPSTREAM：这一整段是相对判据（像素对照 / 刻度-span
//   比例），真数据每 2 秒一刷会全线假红 —— 按头部说明只跑夹具。
if (!REAL && !UPSTREAM) {
  console.log('\n二、延迟页签（拖线平移 / 滚轮纵缩 / 重置）:')
  await js(`(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === '网络延迟'); b && b.click(); return !!b })()`)
  let latency = null
  for (let i = 0; i < 30; i++) {
    await sleep(300)
    latency = JSON.parse(await js(`(() => {
      const svg = document.querySelector('svg[aria-label="节点延迟走势"]')
      if (!svg) return 'null'
      const rect = svg.querySelector('rect[fill="transparent"]')
      const r = rect ? rect.getBoundingClientRect() : null
      const xs = [...svg.querySelectorAll('text')].filter((t) => t.getAttribute('text-anchor') === 'middle').map((t) => t.textContent)
      return JSON.stringify({
        xs,
        rect: r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null,
        lines: svg.querySelectorAll('path[stroke-width="1.5"]').length,
        lineInfo: [...svg.querySelectorAll('path[stroke-width="1.5"]')].map((p) => (p.getAttribute('d') || '').slice(0, 24) + ' | ' + p.getAttribute('stroke')),
        bands: svg.querySelectorAll('path[fill-opacity="0.16"]').length,
        zoomBtns: [...document.querySelectorAll('[data-zoom-controls] button')].map((b) => (b.textContent || '').trim()),
        zoomInChart: !!svg.closest('[data-chart]')?.querySelector('[data-zoom-controls]'),
      })
    })()`))
    if (latency && latency.rect) break
  }
  check('延迟图画出来了（一条线路 + 那块区间 band）', !!latency && latency.lines === 1 && latency.bands === 1,
    JSON.stringify(latency && { lines: latency.lines, bands: latency.bands, lineInfo: latency.lineInfo }))
  check('★ 量程栏右端有「纵轴 − +」缩放钮（不在图表里占绘图区）',
    !!latency && latency.zoomBtns.includes('−') && latency.zoomBtns.includes('+') && latency.zoomInChart === false,
    JSON.stringify(latency && { zoomBtns: latency.zoomBtns, zoomInChart: latency.zoomInChart }))
  const hasCopy = await js(`!!document.querySelector('[data-copy-name], [aria-label="复制机器名"]')`)
  check('★ 标题行不再挂「复制机器名」按钮（2026-12-24 去掉，名字可选中复制）', hasCopy === false, `hasCopy=${hasCopy}`)
  const r = latency?.rect
  if (r) {
    const readXY = async () => JSON.parse(await js(`(() => {
      const svg = document.querySelector('svg[aria-label="节点延迟走势"]')
      if (!svg) return 'null'
      const plot = svg.querySelector('rect[fill="transparent"]')
      const pr = plot ? plot.getBoundingClientRect() : null
      const sr = svg.getBoundingClientRect()
      const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '重置')
      const host = svg.closest('[data-chart]')
      const hb = host ? host.getBoundingClientRect() : null
      const zoomCtl = document.querySelector('[data-zoom-controls]')
      const ticks = [...svg.querySelectorAll('text')].filter((t) => t.getAttribute('text-anchor') === 'end')
        .map((t) => ({ v: parseFloat(t.textContent), cy: sr.top + parseFloat(t.getAttribute('y')) }))
      // 网格线：与刻度**同序**（都从 scale.ticks 渲染），但它的 y 是精确映射 —— 标签那层
      // 有「夹进绘图区」的夹子，拿标签算像素/毫秒比例会被污染（实测差 2.5%）。
      const grid = [...svg.querySelectorAll('line[stroke-dasharray]')].map((l) => Math.round(l.getBoundingClientRect().top * 100) / 100)
      return JSON.stringify({
        plot: pr ? { x: pr.left, y: pr.top, w: pr.width, h: pr.height } : null,
        ticks,
        grid,
        reset: !!btn,
        resetBox: btn ? { r: btn.getBoundingClientRect().right, t: btn.getBoundingClientRect().top, w: btn.getBoundingClientRect().width } : null,
        hostBox: hb ? { r: hb.right, t: hb.top } : null,
        resetInRow: !!(btn && zoomCtl && zoomCtl.contains(btn)),
        resetInChart: !!(btn && host && host.contains(btn)),
        clipped: !!svg.querySelector('g[clip-path]'),
      })
    })()`))
    const spanOf = (ticks) => (ticks.length ? Math.max(...ticks.map((t) => t.v)) - Math.min(...ticks.map((t) => t.v)) : 0)
    // 刻度对 (值, 客户端 y) 就是这套线性映射的采样点：值→y、y→值 都能插出来。
    const byVal = (ticks) => [...ticks].sort((a, b) => b.v - a.v)
    const yOfVal = (ticks, v) => {
      const p = byVal(ticks)
      if (p.length < 2) return null
      let i = p.length - 2
      while (i > 0 && v > p[i].v) i--
      const a = p[i]
      const b = p[i + 1]
      // ★别对负的跨度用 max(1e-9, …) 当除零保护：值降序排下来 b.v - a.v 本来就是负数，
      //   被夹成 1e-9 后除出来是 ±1e9 级的天文数字（2026-10-15 第一版就这么错的）。
      const d = b.v - a.v
      if (Math.abs(d) < 1e-12) return null
      return a.cy + ((v - a.v) / d) * (b.cy - a.cy)
    }
    const valAtY = (ticks, cy) => {
      const p = byVal(ticks)
      if (p.length < 2) return null
      let i = 0
      while (i < p.length - 2 && cy > p[i + 1].cy) i++
      const a = p[i]
      const b = p[i + 1]
      const d = b.cy - a.cy
      if (Math.abs(d) < 1e-12) return null
      return a.v + ((cy - a.cy) / d) * (b.v - a.v)
    }
    const wheelAt = (x, y, deltaY) => send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY })
    const dblAt = async (x, y) => {
      for (const n of [1, 2]) {
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: n })
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: n })
      }
    }

    // ★纵轴不许「跑到外面」（2026-10-15 与同族主题同步）：Y 轴刻度标签与网格线都得待在绘图区里。
    const axisInside = async (where) => {
      const m = JSON.parse(await js(`(() => {
        const svg = document.querySelector('svg[aria-label="节点延迟走势"]')
        const sr = svg.getBoundingClientRect()
        const pr = svg.querySelector('rect[fill="transparent"]').getBoundingClientRect()
        const plotT = pr.top - sr.top
        const plotL = pr.left - sr.left
        return JSON.stringify({
          rel: { plotT, plotB: plotT + pr.height, plotL, plotR: plotL + pr.width },
          // 横轴的刻度文字：不是 text-anchor=end（那些是 Y 轴），也不是图例那几枚
          xlabels: [...svg.querySelectorAll('text')].filter((t) => {
            const a = t.getAttribute('text-anchor')
            return a !== 'end' && a !== 'start'
          }).map((t) => {
            const rr = t.getBoundingClientRect()
            return { text: t.textContent, l: Math.round((rr.left - sr.left) * 10) / 10, r: Math.round((rr.right - sr.left) * 10) / 10 }
          }),
          labels: [...svg.querySelectorAll('text')].filter((t) => t.getAttribute('text-anchor') === 'end').map((t) => {
            const rr = t.getBoundingClientRect()
            return { text: t.textContent, t: Math.round((rr.top - sr.top) * 10) / 10, b: Math.round((rr.bottom - sr.top) * 10) / 10 }
          }),
          grid: [...svg.querySelectorAll('line[stroke-dasharray]')].map((l) => parseFloat(l.getAttribute('y1'))),
        })
      })()`))
      const badLabel = m.labels.filter((l) => l.t < m.rel.plotT - 3 || l.b > m.rel.plotB + 3)
      const badGrid = m.grid.filter((y) => y < m.rel.plotT - 0.5 || y > m.rel.plotB + 0.5)
      check(`${where}：Y 轴刻度标签都不冒出绘图区（上下 3px 容差）`,
        m.labels.length > 0 && badLabel.length === 0,
        badLabel.length ? JSON.stringify(badLabel.slice(0, 3)) : `${m.labels.length} 枚全在框里`)
      check(`${where}：网格线也都画在绘图区里（没有越界刻度）`,
        m.grid.length > 0 && badGrid.length === 0,
        badGrid.length ? JSON.stringify(badGrid.slice(0, 3)) : `${m.grid.length} 条全在框里`)
      // ★X 轴标签也不许横出绘图区（2026-11-21 三审）：这段 SVG 带 overflow-visible，
      //   越界的那半截会被画到图表框外面（第一个标签压 Y 轴、最后一个越右沿）。
      //   诚实标注：当前夹具下 `timeTicks` 生成的刻度本来就落在框内，所以这条断言去掉代码里
      //   的边界夹也照样绿（做过变异测试）—— 它是「防止以后换成别的相位/步长时越界」，不是
      //   「证明现在这条夹子必要」。真要靠它抓回归，得先造一组贴边的夹具。
      const badX = m.xlabels.filter((l) => l.l < m.rel.plotL - 2 || l.r > m.rel.plotR + 2)
      check(`${where}：X 轴时间标签都不横出绘图区（左右 2px 容差）`,
        m.xlabels.length > 0 && badX.length === 0,
        badX.length ? JSON.stringify(badX.slice(0, 3)) : `${m.xlabels.length} 枚全在框里`)
    }
    await axisInside('初始（自动量程）')

    // ── 拖线平移（2026-10-15 与同族主题同步：换掉原来那套「横向拖选一段放大」）──
    {
      const xs = () => js(`[...document.querySelectorAll('svg[aria-label="节点延迟走势"] text')].filter((t) => t.getAttribute('text-anchor') === 'middle').map((t) => t.textContent).join('|')`)
      const cx = r.x + Math.round(r.w * 0.5)
      const cy = r.y + Math.round(r.h * 0.5)
      const dragBy = async (dy) => {
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', buttons: 1, clickCount: 1 })
        for (const f of [0.25, 0.5, 0.75, 1]) {
          await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: Math.round(cy + dy * f), button: 'left', buttons: 1 })
          await sleep(60)
        }
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: Math.round(cy + dy), button: 'left', buttons: 0, clickCount: 1 })
        await sleep(350)
      }
      const t0 = await readXY()
      const xs0 = await xs()
      const ppmOf = (t) => {
        const n = Math.min(t.ticks.length, t.grid.length)
        if (n < 2) return null
        return (t.grid[0] - t.grid[n - 1]) / (t.ticks[n - 1].v - t.ticks[0].v)
      }
      const ppm0 = ppmOf(t0)
      await dragBy(60)
      const t1 = await readXY()
      // ★「框选放大已下线」要用**横向**拖来验：纵向拖本来就不动 X 轴，拿它当判据永远绿。
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx - 120, y: cy, button: 'left', buttons: 1, clickCount: 1 })
      for (const f of [0.25, 0.5, 0.75, 1]) {
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(cx - 120 + 240 * f), y: cy, button: 'left', buttons: 1 })
        await sleep(60)
      }
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx + 120, y: cy, button: 'left', buttons: 0, clickCount: 1 })
      await sleep(300)
      const xs1 = await xs()
      check('★ 框选放大已下线：横向拖过一整段之后 X 轴刻度一字未变', xs1 === xs0, `${xs0} → ${xs1}`)
      const vMid = (Math.min(...t0.ticks.map((t) => t.v)) + Math.max(...t0.ticks.map((t) => t.v))) / 2
      const yv0 = yOfVal(t0.ticks, vMid)
      const yv1 = yOfVal(t1.ticks, vMid)
      check('★ 拖着线走：量程中位那个值跟着鼠标下移 ~60px（1:1 跟手）',
        Math.abs((yv1 - yv0) - 60) <= 6, `位移 ${Math.round(yv1 - yv0)}px（目标 60）`)
      check('拖动之后出现「重置」', t1.reset === true, `reset=${t1.reset}`)
      check('★ 平移不缩放：像素/毫秒比例与拖动前相同（±2%）',
        ppm0 !== null && Math.abs(ppmOf(t1) / ppm0 - 1) <= 0.02, `${ppm0?.toFixed(4)} → ${ppmOf(t1)?.toFixed(4)} px/ms`)
      // ★拖动不该起选区：指针**故意拖到按钮身上**，并再在它上面双击（双击选词是最强触发）。
      {
        const btn = JSON.parse(await js(`(() => {
          const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === '重置')
          const rr = b.getBoundingClientRect()
          return JSON.stringify({ x: Math.round(rr.left + rr.width / 2), y: Math.round(rr.top + rr.height / 2) })
        })()`))
        for (const n of [1, 2]) {
          await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: btn.x, y: btn.y, button: 'left', buttons: 1, clickCount: n })
          await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: btn.x, y: btn.y, button: 'left', buttons: 0, clickCount: n })
          await sleep(90)
        }
        await sleep(250)
        const selTxt = String(await js('String(window.getSelection().toString())'))
        check('★ 在「重置」按钮上双击，也没有选中它的文字', selTxt === '', `选区 ${JSON.stringify(selTxt)}`)
        check('★ 图表整块都是不可选的（user-select: none，这才是「拖不出选区」的根）',
          String(await js(`getComputedStyle(document.querySelector('[data-chart]')).userSelect`)) === 'none',
          String(await js(`getComputedStyle(document.querySelector('[data-chart]')).userSelect`)))
        const cur = String(await js(`getComputedStyle(document.querySelector('svg[aria-label="节点延迟走势"] rect[fill="transparent"]')).cursor`))
        check('★ 图表用默认箭头（没有 grab、也没有自定义光标）', !/grab/.test(cur) && !/url[(]/.test(cur), cur)
        await js(`(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === '重置'); b && b.click(); return true })()`)
        await sleep(350)
      }
      // 往上拖到**真**碰到下沿（lo=0）：一次 300px 只挪掉约 300/绘图区高 的量程，要拖够。
      let t2 = await readXY()
      for (let i = 0; i < 8 && Math.min(...t2.ticks.map((t) => t.v)) > 0; i++) {
        await dragBy(-300)
        t2 = await readXY()
      }
      check('★ 往上拖到边界：下沿停在 0、比例仍不变（整段一起停、不被压扁）',
        Math.min(...t2.ticks.map((t) => t.v)) === 0 && ppm0 !== null && Math.abs(ppmOf(t2) / ppm0 - 1) <= 0.02,
        `刻度 ${JSON.stringify(t2.ticks.map((t) => t.v))}，${ppmOf(t2)?.toFixed(4)} px/ms`)
      await js(`(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === '重置'); b && b.click(); return true })()`)
      await sleep(400)
      const t3 = await readXY()
      check('点「重置」回到自动量程（刻度逐项与拖动前相同）',
        JSON.stringify(t3.ticks.map((t) => t.v)) === JSON.stringify(t0.ticks.map((t) => t.v)),
        `${JSON.stringify(t0.ticks.map((t) => t.v))} → ${JSON.stringify(t3.ticks.map((t) => t.v))}`)
      check('重置之后那枚按钮自己收掉', t3.reset === false, `reset=${t3.reset}`)
    }
    // 悬停：那枚自绘 tooltip 走的是 PingTooltip（最慢的排最前、超时标「无响应」、带丢包率），
    // 这条断言专门盯「换图之后它还接得上」。
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x + Math.round(r.w * 0.5), y: r.y + Math.round(r.h / 2) })
    await sleep(300)
    const tip = await js(`(() => {
      const el = [...document.querySelectorAll('div')].find((d) => (d.textContent || '').includes('北京电信') && (d.className || '').includes('rounded-lg'))
      return el ? el.textContent : null
    })()`)
    check('延迟图悬停出 tooltip（线路名 + 毫秒值）', !!tip && /北京电信/.test(tip) && /ms/.test(tip), JSON.stringify(tip))
    await shot('latency-chart', 'svg[aria-label="节点延迟走势"]')

    // ── 滚轮缩放（2026-10-15 新增）：纵向范围随滚轮收放、锚点不漂、夹子有界、双击复位 ──
    // 判据全部是相对量（刻度值 / 像素位置），夹具与真站两套数据同一套判法。
    const base0 = await readXY()
    if (base0?.plot && base0.ticks.length >= 2) {
      // 纵轴缩放按钮（量程栏右端）：`+` 收窄、`−` 放宽、缩放过出现「重置」、重置回自动量程。
      const spanB = spanOf(base0.ticks)
      await js(`(() => { document.querySelector('[data-zoom-controls] button[aria-label="放大纵轴"]')?.click(); return true })()`)
      await sleep(350)
      const zb1 = await readXY()
      check('点「纵轴 +」：刻度跨度收窄并出现「重置」', spanOf(zb1.ticks) < spanB && zb1.reset === true, `${spanB} → ${spanOf(zb1.ticks)} reset=${zb1.reset}`)
      for (let i = 0; i < 3; i++) {
        await js(`(() => { document.querySelector('[data-zoom-controls] button[aria-label="缩小纵轴"]')?.click(); return true })()`)
        await sleep(320)
      }
      const zb2 = await readXY()
      check('点「纵轴 −」（缩放后连点几下）：刻度跨度放宽、仍显示「重置」', spanOf(zb2.ticks) > spanOf(zb1.ticks) && zb2.reset === true, `${spanOf(zb1.ticks)} → ${spanOf(zb2.ticks)}`)
      await js(`(() => { const b = [...document.querySelectorAll('[data-zoom-controls] button')].find((x) => x.getAttribute('aria-label') === '重置缩放'); b && b.click(); return true })()`)
      await sleep(350)
      const zb3 = await readXY()
      check('点「重置缩放」：刻度回到自动量程、按钮收掉', zb3.reset === false && JSON.stringify(zb3.ticks.map((t) => t.v)) === JSON.stringify(base0.ticks.map((t) => t.v)), `${JSON.stringify(base0.ticks.map((t) => t.v))} → ${JSON.stringify(zb3.ticks.map((t) => t.v))}`)
      const cx = Math.round(base0.plot.x + base0.plot.w / 2)
      const cy = Math.round(base0.plot.y + base0.plot.h / 2)
      const span0 = spanOf(base0.ticks)
      const anchor0 = valAtY(base0.ticks, cy)
      await wheelAt(cx, cy, -120)
      await sleep(350)
      const z1 = await readXY()
      check('滚轮上滚：延迟范围收窄（Y 刻度跨度变小）', spanOf(z1.ticks) < span0, `${span0} → ${spanOf(z1.ticks)}`)
      const drift = Math.abs((yOfVal(z1.ticks, anchor0) ?? 1e9) - cy)
      check('★ 缩放以光标压着的值为锚点（那个值还钉在同一行像素上）', drift <= 6, `锚点 ${anchor0}ms 漂了 ${Math.round(drift)}px`)
      check('滚轮缩放后出现「重置」', z1.reset === true, `reset=${z1.reset}`)
      check('★ 「重置」长在量程栏右端（不再压在图表上）',
        z1.resetInRow === true && z1.resetInChart === false,
        JSON.stringify({ resetInRow: z1.resetInRow, resetInChart: z1.resetInChart }))
      check('绘图区裁剪框在（超范围的值画不出轴外）', z1.clipped === true, `clipped=${z1.clipped}`)
      // 连滚到底：跨度夹在 1ms 下限（刻度只取范围内的整齐数，允许和 1 差半档）
      for (let i = 0; i < 30; i++) { await wheelAt(cx, cy, -120); if (i % 10 === 9) await sleep(90) }
      await sleep(350)
      const z2 = await readXY()
      const sp2 = spanOf(z2.ticks)
      check('连滚到底：跨度收到 1ms 下限就不收了、刻度不为负', sp2 > 0 && sp2 <= 2 && Math.min(...z2.ticks.map((t) => t.v)) >= 0, `跨度 ${sp2}ms`)
      await shot('latency-wheel-in', 'svg[aria-label="节点延迟走势"]')
      // 反向拉爆：顶端封顶（夹具数据顶 42ms → 封顶 = 1000ms）。锚定缩放的跨度按
      // (1-r)+r·f 的步长长：从 1ms 滚到 1000 要 ~52 拍（lo 先贴 0、hi 再上顶），给 70 拍余量。
      for (let i = 0; i < 70; i++) { await wheelAt(cx, cy, 120); if (i % 10 === 9) await sleep(90) }
      await sleep(350)
      const z3 = await readXY()
      const hi3 = Math.max(...z3.ticks.map((t) => t.v))
      const lo3 = Math.min(...z3.ticks.map((t) => t.v))
      // ★封顶参考按**实现**算：cap = max(1000, 数据顶 × 2)。夹具换慢线路时原来那条硬编码
      //   区间会假红（2026-10-15 审出来）。
      const fixtureTop = Math.max(...PING.ping.map((pp) => pp.latency))
      const capRef = Math.max(1000, fixtureTop * 2)
      check('反滚拉爆：顶端封顶、下沿不为负', hi3 >= capRef * 0.7 && hi3 <= capRef * 1.05 && lo3 >= 0,
        `顶 ${hi3} 底 ${lo3}（封顶参考 ${capRef}）`)
      // 双击复位：夹具数据是静止的，刻度应逐项回到和缩放前一模一样
      await dblAt(cx, cy)
      await sleep(400)
      const z4 = await readXY()
      check('★ 双击复位：Y 刻度回到自动量程（与缩放前逐项相同）',
        JSON.stringify(z4.ticks.map((t) => t.v)) === JSON.stringify(base0.ticks.map((t) => t.v)),
        `${JSON.stringify(base0.ticks.map((t) => t.v))} → ${JSON.stringify(z4.ticks.map((t) => t.v))}`)
      check('复位之后「重置」自己收掉', z4.reset === false, `reset=${z4.reset}`)
      // 滚轮被图收走：光标在图上页面不跟着滚（压低视口让页面可滚；图外一点做对照组）
      await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 420, deviceScaleFactor: 1, mobile: false })
      await sleep(700)
      // 把图滚到视口中间再开滚：直接 scrollTo(0,0) 时图在折叠线以下，滚轮点落在视口外，
      // 事件根本到不了图（2026-10-15 第一版就是这么假红的）。
      await js(`document.querySelector('svg[aria-label="节点延迟走势"]').scrollIntoView({ block: 'center' })`)
      await sleep(400)
      const p5 = await readXY()
      if (p5?.plot) {
        const y0 = await js('window.scrollY')
        const wx = Math.round(p5.plot.x + p5.plot.w / 2)
        const wy = Math.round(Math.min(Math.max(p5.plot.y + p5.plot.h / 2, 30), 400))
        await wheelAt(wx, wy, 120)
        await sleep(350)
        const s1 = await js('window.scrollY')
        await wheelAt(20, 200, 120)
        await sleep(350)
        const s2 = await js('window.scrollY')
        check('★ 光标在图上：滚轮被图收走、页面不合着滚', s1 === y0, `scrollY ${y0} → ${s1}`)
        check('对照组：图外同一滚轮页面照常滚（证明刚才不是滚不动）', s2 > y0, `scrollY ${y0} → ${s2}`)
        await js(`document.querySelector('svg[aria-label="节点延迟走势"]').scrollIntoView({ block: 'center' })`)
        await sleep(300)
        const p6 = await readXY()
        await dblAt(Math.round(p6.plot.x + p6.plot.w / 2), Math.round(Math.min(Math.max(p6.plot.y + p6.plot.h / 2, 30), 400)))
        await sleep(300)
      } else {
        check('压低视口后仍拿到绘图区', false, JSON.stringify(p5))
      }
      await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
      await sleep(500)
    } else {
      check('拿到延迟图的 Y 刻度与绘图区（滚轮缩放的前提）', false, JSON.stringify(base0))
    }
  } else {
    check('拿到延迟图的绘图区（拖线平移的前提）', false, '没找到 rect')
  }
}

// ── 三、页签往返：从「网络延迟」切回「资源」 ──
// 2026-10-09 演示站实测：ping 响应少了 `metrics` 键时，切回资源页签的那一帧会读到
// `data.metrics.length` 抛 TypeError、整棵树被 React 卸载（页面直接空白）。真 hub 五个键都带齐
// （所以线上没炸过），但「形状漂移就整页白」这个脆弱点必须钉住 —— 缺键时也要优雅降级。
// ★（2026-10-16，与同族主题同步）同样补上 !UPSTREAM：这里的 b 组靠 `partialShape` 切桩服务的
//   响应形状，上游模式没有本机桩、开关不生效，跑了也不是它要证的东西。
if (!REAL && !UPSTREAM) {
  console.log('\n三、页签往返（网络延迟 → 资源）:')
  const clickTab = (label) => js(`(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === ${JSON.stringify(label)}); b && b.click(); return !!b })()`)
  const waitLatency = async () => { for (let i = 0; i < 40; i++) { await sleep(300); if (await js(`document.querySelector('svg[aria-label="节点延迟走势"]') !== null`)) return true } return false }
  // a) 正常形状（五个键都带齐）：切过去再切回来，六张图必须回来
  await clickTab('网络延迟')
  check('切到延迟页签（图出来）', await waitLatency(), '')
  await clickTab('资源')
  let backN = 0
  for (let i = 0; i < 50; i++) { await sleep(300); backN = await js(`document.querySelectorAll('[data-chart] svg').length`); if (backN >= 6) break }
  check('★ 切回资源：六张图回来（不停在空提示/空白）', backN >= 6, `现在 ${backN} 张`)
  // b) 缺键形状（形状漂移的哨兵）：响应里没有 metrics 键，整页也不许炸
  errors.length = 0
  partialShape = true
  await send('Page.navigate', { url: `${BASE}/node/1` })
  await sleep(1500)
  await clickTab('网络延迟')
  await waitLatency()
  await clickTab('资源')
  let st = { alive: false, charts: 0 }
  for (let i = 0; i < 50; i++) {
    await sleep(300)
    st = JSON.parse(await js(`JSON.stringify({ alive: document.querySelector('header') !== null, charts: document.querySelectorAll('[data-chart] svg').length })`))
    if (st.charts >= 6) break
  }
  check('★ 缺 metrics 键：整页不炸（header 还在、没卸载整棵树）', st.alive === true, JSON.stringify(st))
  check('★ 缺 metrics 键：随后六张图照样画出来', st.charts >= 6, JSON.stringify(st))
  check('缺键切换期间没有未捕获异常', errors.length === 0, errors.slice(0, 2).join(' | '))
  partialShape = false
}

console.log(`\n结果: PASS ${passed} / FAIL ${failed}`)
chrome.kill()
server?.close()
process.exit(failed ? 1 : 0)
