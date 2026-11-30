// hub 1.6.0 的主题侧适配验收：**节点自己的流量按商家进制显示**。
//
// hub 1.6.0（release note「第三方主题」一节）只给公开接口加了一个字段：
//   `traffic_base` —— 1000 或 1024，商家计 1 GB 用的进制。
// 额度字节本身已按商家算法换算过（百分比不读它也对），主题要跟的只有**显示出来的数字**：
// 一台按 1000 计的机器，1e9 字节应当写「1.00 GB」，而不是 1024 口径的「954 MB」。
// 速率、内存/磁盘、以及跨节点的机群合计仍是 1024（官方默认主题 1.5.0 同口径）。
//
// 三组断言（每台夹具都用同一份"1 GB 额度、用了 0.8 GB"的形状，两种进制对照）：
//   A. **千进制节点**：卡片上那格流量写「800.00 MB / 1.00 GB」，不是 1024 口径的「763 MB / 954 MB」。
//   B. **对照组（1024 节点与新字段缺失的老 hub）**：仍按 1024 写「763 MB / 954 MB」，
//      证明适配没把默认口径改了。
//   C. **不受影响的读数**：同一台机器的内存/硬盘/速率在两种进制下逐字相同
//      （它们不是"商家的流量"，跟着 1024 才对）。
//
// 反向自测底账：把 `baseOf` 改成恒回 1024（等价于适配前的构建）再跑，A 组必须红
// （实测 2 FAIL：卡片流量文本与总流量行）；不动源码时全绿。
//
// 用法：node tools/verify_hub160.mjs [截图目录=shots/hub160]
//   先 `npm run build` —— 验的是 dist/，不是源码。
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'

const OUT = process.argv[2] || 'shots/hub160'
mkdirSync(OUT, { recursive: true })
const PORT = 5243
const CDP_PORT = 29643
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webp': 'image/webp', '.woff2': 'font/woff2', '.md': 'text/markdown' }

/* ------------------------------------------------------------------ 夹具
 * 三台机器形状完全相同（1 GB 额度、本月用了 0.8e9 = 800 MB@1000），只有 `traffic_base`
 * 不同 —— 这样任意两条读数之差都只可能来自进制。第三台干脆不给这个 key，代表老 hub。
 */
const GiB = 1024 ** 3
const mk = (id, name, base) => ({
  id, name, sort: id, public: true, online: true, country: 'JP', group: '',
  last_seen: Math.floor(Date.now() / 1000), last_seen_ago: 0,
  metrics: {
    cpu: 12.5, mem_used: 512 * 1024 ** 2, mem_total: 2 * GiB, disk_used: 10 * GiB, disk_total: 40 * GiB,
    net_rx: 1024, net_tx: 2048, load: [0.1, 0.2, 0.3], uptime: 86400, procs: 100, tcp: 50, udp: 10,
    // hub 1.6.0 把同一行流量同时注入 `metrics`（PUBLIC_METRICS 含 total_rx/total_tx/month_*），
    // 所以夹具里这两处必须一致 —— 有的主题优先读 metrics 那一份。
    swap_total: GiB, swap_used: 100 * 1024 ** 2,
    total_rx: 0.4e9, total_tx: 0.4e9, month_rx: 0.4e9, month_tx: 0.4e9,
  },
  os: 'Debian', kernel: '6.1.0', arch: 'x86_64', virt: '', cpu_name: '', cpu_cores: 1,
  mem_total: 2 * GiB, swap_total: GiB, disk_total: 40 * GiB, agent_version: '1.3.0',
  price: 0, currency: 'CNY', billing_cycle: '', expires_at: null,
  traffic_limit: 1e9,          // 1 GB（商家口径），额度字节 hub 已按商家算法换算
  traffic_mode: 'sum', traffic_reset_day: 21,
  month_used: 0.8e9,           // 本月用了 0.8 GB（商家口径）
  total_rx: 0.4e9, total_tx: 0.4e9,
  month_rx: 0.4e9, month_tx: 0.4e9, month_start: '2026-11-21',
  day_rx: 12345678, day_tx: 8765432,
  ...(base === undefined ? {} : { traffic_base: base }),
})
const FLEET = [mk(1, '千进制节点', 1000), mk(2, '二进制节点', 1024), mk(3, '老 hub 节点', undefined)]

const now = Math.floor(Date.now() / 1000)
const METRICS_ROWS = Array.from({ length: 30 }, (_, i) => ({
  ts: now - (30 - i) * 60, cpu: 20 + (i % 5), mem_used: 512 * 1024 ** 2, disk_used: 10 * GiB,
  net_rx: 1024, net_tx: 2048, swap_used: 100 * 1024 ** 2, tcp: 40, udp: 8, procs: 90 + i,
}))

/* ------------------------------------------------------------------ 桩服务器 */
const server = createServer((req, res) => {
  const path = new URL(req.url, `http://127.0.0.1:${PORT}`).pathname
  if (path.startsWith('/api/')) {
    const body =
      path === '/api/me' ? { authed: false, github: false, public_page: true, site: `http://127.0.0.1:${PORT}`, site_name: 'hub160 校验', history_days: 30 }
      : path === '/api/nodes' ? { nodes: FLEET }
      : /^\/api\/nodes\/\d+\/metrics$/.test(path) ? { metrics: METRICS_ROWS, ping: [], probes: {}, loss: {}, step: 60 }
      : path.endsWith('/config') ? {}
      : {}
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    return res.end(JSON.stringify(body))
  }
  const file = join('dist', normalize(path === '/' ? '/index.html' : path).replace(/^(\.\.[/\\])+/, ''))
  const sendHtml = () => { res.writeHead(200, { 'Content-Type': TYPES['.html'] }); res.end(readFileSync('dist/index.html')) }
  if (!existsSync(file) || statSync(file).isDirectory()) return sendHtml()
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
  res.end(readFileSync(file))
})
await new Promise((r) => server.listen(PORT, '127.0.0.1', r))

/* ------------------------------------------------------------------ CDP 驱动 */
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, '--remote-allow-origins=*', '--no-first-run', '--disable-gpu',
  '--hide-scrollbars', '--proxy-server=direct://', '--proxy-bypass-list=*', `--user-data-dir=${join(tmpdir(), `hub160-${CDP_PORT}`)}`, '--no-sandbox', 'about:blank'], { stdio: 'ignore' })
let wsUrl = null
for (let i = 0; i < 80 && !wsUrl; i++) {
  try { wsUrl = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()).find((t) => t.type === 'page')?.webSocketDebuggerUrl } catch { /* 等它起来 */ }
  if (!wsUrl) await sleep(250)
}
if (!wsUrl) throw new Error('Chrome 没起来')
const ws = new WebSocket(wsUrl)
await new Promise((r) => { ws.onopen = r })
let id = 0
const errors = []
const pending = new Map()
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description ?? 'exception')
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args?.map((a) => a.value).join(' '))
}
const send = (m, p = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method: m, params: p })) })
const js = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value
await send('Runtime.enable'); await send('Page.enable')

let pass = 0, fail = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`); if (ok) pass++; else fail++ }
const waitFor = async (expr, ms = 20000) => {
  for (let i = 0; i < Math.ceil(ms / 150); i++) { if (await js(expr)) return true; await sleep(150) }
  return false
}
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  if (r.result?.data) writeFileSync(join(OUT, name), Buffer.from(r.result.data, 'base64'))
}

/** 某台卡片的整段文字（按 data-node-card 取卡根）。 */
const cardText = (nodeId) => js(`(() => {
  const el = document.querySelector('[data-node-card="${nodeId}"]')
  return el ? el.innerText.replace(/\\s+/g, ' ').trim() : null
})()`)

/**
 * 卡片上**读者能读到的全部数字**：可见文字 + `title` 悬停说明。
 * kanso 的累计流量只在悬停说明里（110px 的格子塞不下「累计 4.85 GB」），只比对 innerText 会假红。
 */
const cardAll = (nodeId) => js(`(() => {
  const el = document.querySelector('[data-node-card="${nodeId}"]')
  if (!el) return null
  const title = [...el.querySelectorAll('[title]')].map((n) => n.getAttribute('title')).join(' | ')
  return (el.innerText + ' | ' + title).replace(/\\s+/g, ' ')
})()`)

/* ------------------------------------------------------------------ A / B / C */
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` })
await waitFor(`document.querySelectorAll('[data-node-card]').length >= 3`, 20000)
await sleep(900)

const t1 = await cardText(1)
const t2 = await cardText(2)
const t3 = await cardText(3)
if (process.env.HUB160_DEBUG) {
  for (const [n, t] of [[1, t1], [2, t2], [3, t3]]) console.log(`\n---- card ${n} ----\n${t}`)
  console.log('\n---- metrics cell 1 ----\n' + await js(`(() => {
    const el = document.querySelector('[data-node-card="1"]')
    const cell = el && el.querySelector('[data-metrics]')
    return cell ? cell.outerHTML.slice(0, 1500) : 'NO [data-metrics]'
  })()`))
}

console.log('=== A、千进制节点（traffic_base=1000）：流量按商家的 1 GB = 1000 MB 写 ===')
check('★ 卡片在场（三台都渲染出来了）', !!t1 && !!t2 && !!t3, `${!!t1}/${!!t2}/${!!t3}`)
check('★ 额度与用量按千进制写「800 MB / 1.00 GB」', /800 MB \/ 1\.00 GB/.test(t1 ?? ''), '')
check('★ 没有 1024 口径的读数（762.94 / 953.67 MB 不该出现）', !/762\.94|953\.67 MB/.test(t1 ?? ''), '')
// 三档主题底部的写法不同（rakugaki 带 ↓ ↑ 箭头、jikasei 只有数字、kanso 在悬停说明里），
// 所以只认数字：千进制下 0.4e9 是「400 MB」，1024 口径会写成「381 MB」。
const all1 = await cardAll(1)
check('★ 总流量也按千进制写（累计 400 MB，不是 381 MB）', /(^|[^\d.])400 MB(?!\s*\/)/.test(all1 ?? '') && !/(^|[^\d.])381 MB/.test(all1 ?? ''), '')

console.log('\n=== B、对照组：1024 节点与老 hub（没有 traffic_base）仍按 1024 写 ===')
for (const [label, text] of [['1024 节点', t2], ['老 hub 节点', t3]]) {
  check(`★ ${label}：额度与用量是 1024 口径（762.94 / 953.67 MB）`, /762\.94 \/ 953\.67 MB/.test(text ?? ''), '')
  check(`${label}：不出现千进制读数（800 MB / 1.00 GB）`, !/800 MB \/ 1\.00 GB/.test(text ?? ''), '')
}

console.log('\n=== C、不属于"商家流量"的读数：两种进制下逐字相同 ===')
/** 卡片里「内存 … 硬盘 …」那一段（卡片上唯一会写这两个词的地方）。 */
const memDisk = (text) => {
  // 从「内存」到「流量」之间那一段（流量那格因进制而不同，不属于本组断言）。
  // kanso 中间还有一格「存储」，所以切到「流量」为止，三种主题都适用。
  const m = /内存 .*?流量/.exec(text ?? '')
  return m ? m[0].replace(/\s*流量$/, "").trim() : null
}
const m1 = memDisk(t1)
const m2 = memDisk(t2)
const m3 = memDisk(t3)
check('★ 内存 / 硬盘读数两种进制下完全一样', !!m1 && m1 === m2 && m2 === m3, `${m1} | ${m2} | ${m3}`)
// 各主题把这几个数写在不同位置：rakugaki / jikasei 直接印在格子里（「512 MB / 2.00 GB」），
// kanso 印在格子的 title 悬停说明里。两处都是 1024 口径，断言只认「同一个数被写出来」。
const s1 = await cardAll(1)
check('★ 内存仍是 1024 口径（512 MB / 2.00 GB 出现在卡片上）', /512 MB \/ 2\.00 GB/.test(s1 ?? ''), '')
check('★ 硬盘仍是 1024 口径（10.00 / 40.00 GB）', /10\.00 \/ 40\.00 GB/.test(s1 ?? ''), '')

console.log('\n=== D、详情页：今日流量按商家进制写 ===')
await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/node/1` })
await waitFor(`document.body.innerText.includes('今日流量')`, 15000)
await sleep(700)
const detail = await js(`document.body.innerText.replace(/\\s+/g, ' ')`)
check('★ 详情页「今日流量」按千进制写（12.3 MB / 8.77 MB）', /今日流量 ↓ 12\.3 MB · ↑ 8\.77 MB/.test(detail ?? ''), '')
await shot('detail-1000.png')

await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` })
await waitFor(`document.querySelectorAll('[data-node-card]').length >= 3`, 20000)
await sleep(800)
await shot('cards.png')

check('全程控制台无异常', errors.length === 0, errors.slice(0, 2).join(' | ').slice(0, 200))

console.log(`\n${pass} PASS / ${fail} FAIL`)
chrome.kill()
server.close()
process.exit(fail ? 1 : 0)
