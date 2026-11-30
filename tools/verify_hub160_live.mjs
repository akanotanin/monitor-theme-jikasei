// 真 hub（hub 1.6.0+）上的渲染冒烟：本地 dist + 真 /api。
//
// 目的与 verify_hub160 不同：那边用桩数据穷举三种 traffic_base；这边回答一个问题 ——
// **接上真的 1.6.0 hub 之后，页面上的流量数字有没有变**：对 `traffic_base=1024` 的节点，
// 卡片读数应当逐字等于 1024 口径的老写法；按 1000 计的节点则按千进制写（见 baseOf）。
//
// 用法：node tools/verify_hub160_live.mjs [截图目录=shots/hub160-live] [本地端口=5288]
//   前置：起一个把 /api 反代到目标 hub 的静态服务，例如
//     node tools/serve.mjs 5199 '' '' http://127.0.0.1:<隧道端口>   # 再跑本脚本…5199
//   端口可任意；hub 侧需 1.6.0+（要有 traffic_base 字段，否则最后一组断言会红）。
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'

const OUT = process.argv[2] || 'shots/hub160-live'
const PORT = Number(process.argv[3] || 5288)
mkdirSync(OUT, { recursive: true })
const CDP_PORT = 29653

const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, '--remote-allow-origins=*', '--no-first-run', '--disable-gpu',
  '--hide-scrollbars', '--proxy-server=direct://', '--proxy-bypass-list=*', `--user-data-dir=${join(tmpdir(), `hub160live-${CDP_PORT}`)}`, '--no-sandbox', 'about:blank'], { stdio: 'ignore' })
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
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  if (r.result?.data) writeFileSync(join(OUT, name), Buffer.from(r.result.data, 'base64'))
}

// 与 themes 里同一套 1024 换算（独立实现，避免"拿被测代码验被测代码"）。
const UNITS = ["B", "KB", "MB", "GB", "TB", "PB"]
function bytes1024(n) {
  if (!n || n < 1) return "0 B"
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), UNITS.length - 1)
  let v = n / 1024 ** i
  const places = i === 0 ? 0 : v >= 100 ? 0 : v >= 10 ? 1 : 2
  if (Number(v.toFixed(places)) >= 1024 && i < UNITS.length - 1) { v = n / 1024 ** (i + 1); return `${v.toFixed(i + 1 === 0 ? 0 : 2)} ${UNITS[i + 1]}` }
  return `${v.toFixed(places)} ${UNITS[i]}`
}
function pair1024(used, total) {
  const u = Math.max(0, used), t = Math.max(0, total)
  const bu = u < 1 ? -1 : Math.min(Math.floor(Math.log(u) / Math.log(1024)), UNITS.length - 1)
  const bt = t < 1 ? -1 : Math.min(Math.floor(Math.log(t) / Math.log(1024)), UNITS.length - 1)
  if (u > 0 && t > 0 && bu === bt) {
    const f = (n) => (n / 1024 ** bt).toFixed(bt === 0 ? 0 : 2)
    if (Number(f(t)) >= 1024 && bt < UNITS.length - 1) return `${f(u)} / ${(t / 1024 ** (bt + 1)).toFixed(2)} ${UNITS[bt + 1]}`
    return `${f(u)} / ${f(t)} ${UNITS[bt]}`
  }
  return `${bytes1024(u)} / ${bytes1024(t)}`
}

await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` })
for (let i = 0; i < 120; i++) {
  if ((await js(`document.querySelectorAll('[data-node-card]').length`)) >= 3) break
  await sleep(200)
}
await sleep(1200)

const nodes = await (await fetch(`http://127.0.0.1:${PORT}/api/nodes`)).json()
const fleet = nodes.nodes ?? []
const CARD_TEXT = await js(`(() => {
  const out = {}
  for (const el of document.querySelectorAll('[data-node-card]')) {
    const title = [...el.querySelectorAll('[title]')].map((n) => n.getAttribute('title')).join(' | ')
    out[el.getAttribute('data-node-card')] = (el.innerText + ' | ' + title).replace(/\\s+/g, ' ')
  }
  return out
})()`)
const shown = Object.keys(CARD_TEXT ?? {}).length
check('真 hub 上卡片渲染出来', shown >= 3, `${shown} 张`)

// 每一台：卡片上必须出现 1024 口径的「已用 / 额度」——与独立实现算出来的字符串逐字相同。
let matched = 0
const misses = []
for (const n of fleet) {
  const text = CARD_TEXT?.[String(n.id)]
  if (!text) { misses.push(`${n.id} 无卡片`); continue }
  const want = pair1024(n.month_used ?? (n.month_rx ?? 0) + (n.month_tx ?? 0), n.traffic_limit)
  if (text.includes(want)) matched++
  else misses.push(`${n.id} 期望「${want}」不在卡片里`)
}
check('★ 每台卡片的「已用 / 额度」= 1024 口径（与独立换算逐字相同）', matched === fleet.length, `${matched}/${fleet.length}${misses.length ? ' · ' + misses.join('；') : ''}`)

const anyBase = fleet.filter((n) => n.traffic_base !== undefined).length
check('真 hub 已对每台节点下发 traffic_base', anyBase === fleet.length, `${anyBase}/${fleet.length}`)
const bases = [...new Set(fleet.map((n) => n.traffic_base ?? 1024))].sort()
console.log(`   这次读到的进制：${bases.join(' / ')}（全是 1024 时，卡片读数与适配前应当逐字相同）`)

await shot('live-cards.png')
check('控制台无异常', errors.length === 0, errors.slice(0, 2).join(' | ').slice(0, 200))

console.log(`\n${pass} PASS / ${fail} FAIL`)
chrome.kill()
process.exit(fail ? 1 : 0)
