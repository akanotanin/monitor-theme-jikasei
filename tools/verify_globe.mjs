// 「节点地球」的验收：本机伺服 dist/ + 桩 /api/nodes，用 headless Chrome 跑一遍，把地球的
// **结构**（岸线/经纬网/针/引线/标签/地区）与**行为**（自转、拖拽、点针开机、地区筛选、开关）
// 逐条断言。几何在 src/lib/globe.ts 里与上游逐点比对过
// （见 src/lib/globe.test.ts 的第①组），这里管的是"装进页面之后还对不对"。
//
// 用法：node tools/verify_globe.mjs [截图目录=shots/globe]
//   先 `npm run build` —— 验的是 dist/，不是源码。
//
// 三条最要紧的断言：
//   · **标签不压地球**（每个标签的 x 都在圆盘之外）—— 它一旦落到圆盘上，整个"引线连到
//     旁边的字"的读法就散了，而截图不一定看得出来（屏幕上只像是字挪了位置）。
//   · **抽稀之后的岸线不许有一条越出圆盘**（背面的大陆翻到正面）—— 这是裁边那一步的
//     唯一直接证据。
//   · **点地区真的会只留下该地区的机器**，再点「全部」真的回来 —— 筛选错了不会报错，
//     页面只是显示别的机器。
//
// 性能只量"本机"：主线程占用率与重画次数（按档位的 idleMs）。**不要**把这里的数字
// 当成"手机上流畅"的证据 —— 手机上走的是 low 档，真机体感得真机看。
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { linkDivisor } from '../src/lib/globe.ts'
import { setTimeout as sleep } from 'node:timers/promises'

const OUT = process.argv[2] || 'shots/globe'
const PORT = 5201
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' }

// 七台演示机（**合成夹具，不含任何真实站点的数据**）：国家分布与常见的自建机队一样
// （US×3 / JP×3 / DE×1），名字里带城市线索（圣何塞 / 东京 / 法兰克福）正好走城市线索那条路，
// 另有一台 Ashburn —— 它是新补进线索表的城市（旧版这台落国家码「US」，现在有城名，
// 顺带证明线索表扩展真的生效）。初始视角下这七台一半在地球背面 ——
// 「背面不画」那条边界就是靠它压出来的（26 台那套全在正面，压不出这个）。
const LIVE = JSON.parse(readFileSync('tools/globe-nodes-fixture.json', 'utf8'))
// 合成那一套：26 台、八个国家、一台离线 —— 拿它压一压标签堆叠与左右分流
// （七台那套一半在地球背面，压不出两摞标签都排满的样子）。
// 名字一律走「示例 + 线索」这套中性写法（与既有护栏里的「节点一/节点二」同一口径），
// 城市线索（SH / 广州 / HK / 首尔 / SG / SJC / Tokyo）与各国台数都照着要覆盖的分支留的。
const synth = (name, country, online = true, id = 0) => ({
  id, name, sort: id, public: true, online, country, group: '', last_seen: Math.floor(Date.now() / 1000),
  metrics: null, os: 'Debian', kernel: '6.1.0', arch: 'x86_64', virt: '', cpu_name: '', cpu_cores: 1,
  mem_total: 0, swap_total: 0, disk_total: 0, agent_version: '1.2.0', price: 0, currency: 'CNY',
  billing_cycle: '', expires_at: null, traffic_limit: 0, traffic_mode: '', traffic_reset_day: 1,
  total_rx: 0, total_tx: 0, month_rx: 0, month_tx: 0, month_start: '', day_rx: 0, day_tx: 0,
})
const FLEET = [
  synth('示例 SH', 'CN', true, 1), synth('示例 广州', 'CN', true, 2), synth('示例三', 'HK', true, 3),
  synth('示例 HK 一', 'HK', true, 4), synth('示例 HK 二', 'HK', true, 5), synth('示例 HK 三', 'HK', true, 6),
  synth('示例 落地', 'HK', false, 7), synth('示例 TW 一', 'TW', true, 8), synth('示例 JP 一', 'JP', true, 9),
  synth('示例 JP 二', 'JP', true, 10), synth('示例 JP 三', 'JP', true, 11), synth('示例 JP 四', 'JP', true, 12),
  synth('示例 首尔 一', 'KR', true, 13), synth('示例 SG 一', 'SG', true, 14), synth('示例 SG 二', 'SG', true, 15),
  synth('示例 SG 三', 'SG', true, 16), synth('示例 SJC 一', 'US', true, 17), synth('示例 US 一', 'US', true, 18),
  synth('示例 US 二', 'US', true, 19), synth('示例 US 三', 'US', true, 20), synth('示例 US 四', 'US', true, 21),
  synth('示例 US 五', 'US', true, 22), synth('示例 NL 一', 'NL', true, 23), synth('示例 DE 一', 'DE', true, 24),
  synth('某台没查到的机器', '', true, 25), synth('某台奇怪的', 'XA', true, 26),
  // 故意长到顶：右摞的「JP · Example Tokyo Datacenter Gen 2」估出来约 226 个用户单位，
  // 远超两摞距画布边缘的 126 —— 窄屏上必须靠画布留白（viewBox 往两边撑开）才不被裁。
  synth('Example Tokyo Datacenter Gen 2', 'JP', true, 27),
]

let fleet = LIVE.nodes
// 这台机群里有落点的台数：国家码为空或不在表里、又认不出城市的，不上地球。
const LOCATED = FLEET.filter((n) => n.country && n.country !== 'XA').length

let config = {}

const sendHtml = (res) => {
  res.writeHead(200, { 'Content-Type': TYPES['.html'] })
  res.end(readFileSync('dist/index.html'))
}

const server = createServer((req, res) => {
  const path = new URL(req.url, `http://127.0.0.1:${PORT}`).pathname
  if (path.startsWith('/api/')) {
    // 详情页要吃资源历史：一律回 `{}` 的话它会抛在 `metrics.length` 上、整页空白，
    // 而"空白"在断言里只表现为 URL 变了 —— 于是"点得开"这条会假绿。
    if (path.includes('/metrics')) {
      const series = new URL(req.url, 'http://x').searchParams.get('series')
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      return res.end(JSON.stringify(series === 'ping'
        ? { ping: Array.from({ length: 12 }, (_, i) => ({ ts: Math.floor(Date.now() / 1000) - (11 - i) * 60, task_id: 1, latency: 40 + i })), probes: { 1: '电信' }, loss: {} }
        : { step: 60, metrics: Array.from({ length: 20 }, (_, i) => ({ ts: Math.floor(Date.now() / 1000) - (19 - i) * 60, cpu: 10 + (i % 5), mem_used: 4e8 + i * 1e6, disk_used: 5e9, net_rx: 1024, net_tx: 512 })) }))
    }
    const body = path === '/api/me' ? { authed: false, github: false, public_page: true, site: `http://127.0.0.1:${PORT}`, site_name: '地球验收', history_days: 30 }
      : path === '/api/nodes' ? { nodes: fleet }
      : path.endsWith('/config') ? config
      : {}
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    return res.end(JSON.stringify(body))
  }
  const file = join('dist', normalize(path === '/' ? '/index.html' : path).replace(/^(\.\.[/\\])+/, ''))
  if (!existsSync(file) || statSync(file).isDirectory()) return sendHtml(res)
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
  res.end(readFileSync(file))
})
await new Promise((r) => server.listen(PORT, '127.0.0.1', r))
mkdirSync(OUT, { recursive: true })

const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
].find((p) => existsSync(p)) || 'chrome'

let chrome, dbgPort, wsUrl = null
for (let attempt = 0; attempt < 2 && !wsUrl; attempt++) {
  dbgPort = 9920 + Math.floor(Math.random() * 60)
  chrome?.kill()
  chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${dbgPort}`, '--remote-allow-origins=*',
    '--no-first-run', '--disable-gpu', '--hide-scrollbars', '--window-size=1440,900',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--user-data-dir=' + (process.env.TEMP || '/tmp') + '/globecheck-' + dbgPort + '-' + Date.now(), 'about:blank'], { stdio: 'ignore' })
  for (let i = 0; i < 100 && !wsUrl; i++) {
    try { wsUrl = (await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json()).find((t) => t.type === 'page')?.webSocketDebuggerUrl } catch { /* 等它起来 */ }
    if (!wsUrl) await sleep(300)
  }
  if (!wsUrl) console.log(`第 ${attempt + 1} 次启动 Chrome（端口 ${dbgPort}）没起来，换端口重试`)
}
if (!wsUrl) throw new Error('Chrome 起不来：先看看是不是堆了太多测试实例（按 --user-data-dir 前缀清一遍）')

let id = 0
const pending = new Map()
const ws = new WebSocket(wsUrl)
await new Promise((r) => { ws.onopen = r })
const send = (m, p = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method: m, params: p })) })
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
const js = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value
await send('Runtime.enable'); await send('Page.enable')
// headless 里窗口本身没有焦点：el.focus() 只改 activeElement、不派发 focus/focusin 事件 ——
// 「聚焦在针上、Enter 打开」这套键盘交互的测试需要真事件（2026-10-12）。
await send('Emulation.setFocusEmulationEnabled', { enabled: true })
let errors = []
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text) })

let pass = 0, fail = 0
const check = (name, ok, extra = '') => { console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`); if (ok) pass++; else fail++ }
/** 只截地球那一块（`clip` 按页面坐标裁）：README 里那张图和肉眼对照都用它。 */
const shotPanel = async (name) => {
  const raw = await js(`(() => { const r = document.querySelector('.globe-panel').getBoundingClientRect(); return JSON.stringify({ x: Math.round(r.x), y: Math.round(r.y + scrollY), width: Math.round(r.width), height: Math.round(r.height), scale: 2 }) })()`)
  const r = await send('Page.captureScreenshot', { format: 'png', clip: JSON.parse(raw) })
  if (r.result?.data) (await import('node:fs')).writeFileSync(join(OUT, name), Buffer.from(r.result.data, 'base64'))
}
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  if (r.result?.data) (await import('node:fs')).writeFileSync(join(OUT, name), Buffer.from(r.result.data, 'base64'))
}
/** 只截**地区侧栏**那一块：改前/改后对照图（HK 一行 / 两行）用它，与站长报的那张同一口径。 */
const shotSide = async (name) => {
  const raw = await js(`(() => { const r = document.querySelector('.globe-side').getBoundingClientRect(); return JSON.stringify({ x: Math.round(r.x), y: Math.round(r.y + scrollY), width: Math.round(r.width), height: Math.round(r.height), scale: 2 }) })()`)
  const r = await send('Page.captureScreenshot', { format: 'png', clip: JSON.parse(raw) })
  if (r.result?.data) (await import('node:fs')).writeFileSync(join(OUT, name), Buffer.from(r.result.data, 'base64'))
}

// 页面上要断言的都在这一段里取回来。**别在模板字符串里写反引号或正则**（踩过）。
const READ = `(() => {
  const panel = document.querySelector('.globe-panel');
  const svg = panel ? panel.querySelector('svg') : null;
  const atlas = panel ? panel.querySelector('.globe-atlas') : null;
  const land = svg ? svg.querySelector('.globe-land') : null;
  const coast = svg ? svg.querySelector('.globe-coast') : null;
  const labels = panel ? [...panel.querySelectorAll('.globe-label')] : [];
  const pins = panel ? [...panel.querySelectorAll('.globe-pin')] : [];
  const hits = panel ? [...panel.querySelectorAll('.hit')] : [];
  const regs = panel ? [...panel.querySelectorAll('.globe-reg')] : [];
  const zones = panel ? [...panel.querySelectorAll('.globe-zone')] : [];
  const caption = panel ? panel.querySelector('.globe-caption') : null;
  const nums = (d) => (d || '').split(' ').filter((t) => t !== '' && !isNaN(Number(t))).map(Number);
  const coords = nums(coast ? coast.getAttribute('d') : '');
  const cx = 230, cy = 112, r = 92;
  let far = 0;
  for (let i = 0; i + 1 < coords.length; i += 2) if (Math.sqrt(Math.pow(coords[i] - cx, 2) + Math.pow(coords[i + 1] - cy, 2)) > r + 0.06) far++;
  const xs = labels.map((t) => Number(t.getAttribute('x')));
  const ys = labels.map((t) => Number(t.getAttribute('y')));
  const nums2 = (d) => (d || '').split(' ').filter((t) => t !== '' && !isNaN(Number(t))).map(Number);
  const area = nums2(land ? land.getAttribute('d') : '');
  return JSON.stringify({
    panel: !!panel, svg: !!svg,
    viewBox: svg ? svg.getAttribute('viewBox') : null,
    ocean: svg ? svg.querySelectorAll('.globe-ocean').length : 0,
    disk: svg ? svg.querySelectorAll('.globe-disk').length : 0,
    // ★2026-11-07：渐变的 id 改成了 useId（同页两颗地球不撞），不再写死那个 id。
    //   按「圆盘自己的 radialGradient 里那几个 stop」数，与 id 无关。
    shade: svg ? svg.querySelectorAll('radialGradient stop').length : 0,
    landPts: area.length / 2,
    coastPts: coords.length / 2,
    coastOutside: far,
    wires: svg ? svg.querySelectorAll('.globe-wire').length : 0,
    sweeps: svg ? svg.querySelectorAll('.globe-sweep').length : 0,
    links: svg ? svg.querySelectorAll('.globe-link').length : 0,
    stems: panel ? panel.querySelectorAll('.globe-stem').length : 0,
    base: panel ? panel.querySelectorAll('.globe-base').length : 0,
    selected: panel ? panel.querySelectorAll('.globe-selected').length : 0,
    labels: labels.length, pins: pins.length, hits: hits.length,
    hitData: hits.map((h) => ({ node: h.getAttribute('data-node'), index: Number(h.getAttribute('data-index')), region: h.getAttribute('data-region'), online: h.getAttribute('data-online') === '1' })),
    labelSide: xs.map((x) => (x < cx ? 'L' : 'R')),
    labelMinDist: xs.length ? Math.min.apply(null, xs.map((x) => Math.abs(x - cx))) : 999,
    labelY: ys.map((y) => y - 3),
    // 标签的**实际墨迹盒**（不是估的宽度）：比它跟 SVG 视口盒一比，就知道有没有被裁。
    labelBox: labels.map((t) => { const r = t.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)] }),
    labelText: labels.map((t) => t.textContent),
    svgBox: svg ? (() => { const r = svg.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)] })() : null,
    caption: caption ? caption.textContent : null,
    sideTitle: panel ? panel.querySelector('.globe-side-title').textContent : null,
    sideHint: panel && panel.querySelector('.globe-side-hint') ? panel.querySelector('.globe-side-hint').textContent : null,
    zones: zones.map((b) => {
      const sp = b.querySelector('span')
      const cnt = b.querySelector('b')
      return {
        text: sp ? sp.textContent : (b.textContent || '').trim(),
        count: cnt ? Number((cnt.textContent || '').replace(/[^0-9]/g, '')) : Number(b.getAttribute('data-count') || 0),
        key: b.getAttribute('data-zone') || '',
        on: b.getAttribute('aria-pressed') === 'true',
        aria: b.getAttribute('aria-label') || '',
        title: b.getAttribute('title') || '',
      }
    }),
    regs: regs.map((b) => ({ text: b.querySelector('span').textContent, count: Number(b.querySelector('b').textContent), on: b.getAttribute('aria-pressed') === 'true', title: b.getAttribute('title') || '', dot: b.querySelector('.globe-reg-dot') !== null })),
    flags: regs.length === (panel ? panel.querySelectorAll('.globe-reg-flag').length : 0),
    dimPins: panel ? panel.querySelectorAll('.globe-pin-group[data-zone-dim="1"]').length : 0,
    dimRegions: panel ? [...panel.querySelectorAll('.globe-pin-group[data-zone-dim="1"] .hit')].map((h) => h.getAttribute('data-region') || '') : [],
    flagSrc: panel && panel.querySelector('.globe-reg-flag') ? panel.querySelector('.globe-reg-flag').getAttribute('src') : null,
    atlas: atlas ? { h: Math.round(atlas.getBoundingClientRect().height), w: Math.round(atlas.getBoundingClientRect().width), touch: getComputedStyle(atlas).touchAction, cursor: getComputedStyle(atlas).cursor } : null,
    cols: panel ? getComputedStyle(panel).gridTemplateColumns : null,
    landFill: land ? getComputedStyle(land).fill : null,
    pinStroke: pins.length ? getComputedStyle(pins[0]).stroke : null,
    labelFill: labels.length ? getComputedStyle(labels[0]).fill : null,
    warn: (() => {
      const el = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      el.style.stroke = 'var(--warn)';
      document.body.appendChild(el);
      const v = getComputedStyle(el).stroke;
      el.remove();
      return v;
    })(),
    labelPaint: labels.length ? getComputedStyle(labels[0]).paintOrder : null,
    captionFont: caption ? getComputedStyle(caption).fontSize : null,
    cards: document.querySelectorAll('[data-slot="card"][role="button"]').length,
    toggle: (() => { const b = document.querySelector('.globe-toggle'); return b ? { pressed: b.getAttribute('aria-pressed'), title: b.getAttribute('title'), w: Math.round(b.getBoundingClientRect().width), h: Math.round(b.getBoundingClientRect().height), cls: b.className } : null })(),
    icons: [...document.querySelectorAll('header button, header a')].map((b) => b.getAttribute('title')).filter((t) => t !== null),
    stored: (() => { try { return localStorage.getItem('jikasei:globe') } catch (e) { return 'ERR' } })(),
    url: location.pathname,
    heading: document.body.innerText.slice(0, 80),
  });
})()`

const open = async (opts = {}) => {
  errors = []
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` })
  let state = null
  for (let i = 0; i < 40; i++) {
    await sleep(250)
    const raw = await js(READ)
    if (!raw) continue
    state = JSON.parse(raw)
    if (opts.wantGlobe === false ? i > 6 : state.panel) break
  }
  return state
}

/** 与 @/lib/globe 的 links() 同一套抽样公式：跨地区、且 (a·7 + b·3) % divisor === 1。
 *  除数走 linkDivisor（小机群 8 抽一；针一多除数跟着涨、大机群收口）—— 别再写死 8。 */
const expectLinks = (hits) => {
  const online = hits.filter((h) => h.online)
  const divisor = linkDivisor(1, online.length)
  let n = 0
  for (let a = 0; a < online.length; a++) {
    for (let b = a + 1; b < online.length; b++) {
      if (online[a].region === online[b].region) continue
      if ((online[a].index * 7 + online[b].index * 3) % divisor !== 1) continue
      n++
    }
  }
  return n
}

/** ★ 标签有没有被 SVG 的视口裁掉：逐行比"文字的墨迹盒"与"SVG 视口盒"。 */
const clipped = (st) => st.labelBox.filter(([l, r]) => l < st.svgBox[0] - 1 || r > st.svgBox[1] + 1)

console.log('\n=== 一、七台演示机（合成夹具，桌面 1440×900） ===')
fleet = LIVE.nodes
let s = await open()
check('地球面板画出来了', s?.panel === true && s.svg === true)
check('画布是上游那套 460×240', s.viewBox === '0 0 460 240', s.viewBox)
check('海底/圆盘/明暗三件都在', s.ocean === 1 && s.disk === 1 && s.shade === 3, `${s.ocean}/${s.disk}/${s.shade}`)
check('岸线画出来了（几百个点，不是空路径）', s.landPts > 200, `${s.landPts} 个点`)
check('★ 没有一条岸线越出圆盘', s.coastOutside === 0, `${s.coastOutside} 个点在外面`)
check('经纬网在（medium 档 12 条经 + 5 条纬 + 赤道）', s.wires >= 17, `${s.wires} 条`)
check('扫掠经线 1 条（medium 档）', s.sweeps === 1, `${s.sweeps} 条`)
check('圆盘下沿那条基线 1 条', s.base === 1)
const visible = s.hits
check('每台看得见的机器一枚针、一条引线、一行字', s.pins === visible && s.stems === visible && s.labels === visible, `${s.pins}/${s.stems}/${s.labels} vs ${visible}`)
check('★ 标签全在圆盘之外（不压在地球上）', s.labelMinDist > 92, `最近的 ${Math.round(s.labelMinDist)} > 92`)
check('★ 没有一行标签被画布裁掉', clipped(s).length === 0, JSON.stringify(clipped(s)))
check('标签落在画布内（y 在 12~204）', s.labelY.every((y) => y >= 12 && y <= 204), JSON.stringify(s.labelY))
check('引线抽样与公式一致', s.links === expectLinks(s.hitData), `${s.links} 条 vs 算出的 ${expectLinks(s.hitData)}`)
check('左右两摞数量均衡（差 ≤ 2）', Math.abs(s.labelSide.filter((x) => x === 'L').length - s.labelSide.filter((x) => x === 'R').length) <= 2, JSON.stringify(s.labelSide))
check('底部文案：ORTHOGRAPHIC + 经纬度 + 档位', /^ORTHOGRAPHIC · \d+°[EW] \d+°[NS] · MEDIUM$/.test(s.caption || ''), s.caption)
check('洲筛选条第一格是「全部」并给出总台数', s.zones[0]?.text === '全部' && s.zones[0]?.count === 7 && s.zones[0]?.on === true, JSON.stringify(s.zones[0]))
check('洲筛选条列出出现过的洲（亚洲 3 / 欧洲 1 / 北美 3，按固定洲序）',
  JSON.stringify(s.zones.slice(1).map((z) => [z.text, z.count])) === JSON.stringify([['亚洲', 3], ['欧洲', 1], ['北美', 3]]),
  JSON.stringify(s.zones.slice(1).map((z) => [z.text, z.count])))
check('洲筛选条的 data-zone 与固定洲序一致（all → asia → europe → namerica）',
  JSON.stringify(s.zones.map((z) => z.key)) === JSON.stringify(['all', 'asia', 'europe', 'namerica']),
  JSON.stringify(s.zones.map((z) => z.key)))
check('洲筛选格的可访问名带台数（读屏不只听到洲名）',
  s.zones.find((z) => z.text === '亚洲')?.aria === '亚洲，3 台',
  JSON.stringify(s.zones.map((z) => [z.text, z.aria])))
check('地区行按台数从多到少（东京 3、圣何塞 2、法兰克福 1、阿什本 1）',
  JSON.stringify(s.regs.map((r) => [r.text, r.count])) === JSON.stringify([['Tokyo', 3], ['San Jose', 2], ['Frankfurt am Main', 1], ['Ashburn', 1]]),
  JSON.stringify(s.regs.map((r) => [r.text, r.count])))
check('每一行地区都配了旗子（洲筛选条不带旗子）', s.flags === true && s.flagSrc === '/flags/JP.svg?v=4', `${s.flagSrc}`)
check('没选洲也没选地区时选中的只有「全部」那一格', s.zones[0]?.on === true && s.zones.slice(1).every((z) => !z.on) && s.regs.every((r) => !r.on), JSON.stringify({ zones: s.zones.map((z) => z.on), regs: s.regs.map((r) => r.on) }))
check('侧栏标题就是「地区」（还没定位）', s.sideTitle === '地区', s.sideTitle)
check('★ 针用主题里那个琥珀色（--warn）的空心环、标签垫了底色描边', s.pinStroke === s.warn && s.labelPaint === 'stroke', `${s.pinStroke} vs ${s.warn} / ${s.labelPaint}`)
check('圆盘高度 280（上游同值）', s.atlas?.h === 280, `${s.atlas?.h}`)
check('桌面是两列（地球 1.35 : 侧栏 0.65）', String(s.cols).split(' ').length === 2, s.cols)
check('顶栏那枚开关在、默认是按下的（默认开）', s.toggle?.pressed === 'true' && s.toggle?.w === 36 && s.toggle?.h === 36, JSON.stringify(s.toggle))
// 顺序钉住是为了让「谁被挪走了」一眼可见。搜索那格不在这张表里 —— 它是个 <input>（收起时是
// 一枚方形图标），不是按钮；它的位置与开合由 tools/verify_search.mjs 管。
check('顶栏顺序：登录 → 卡片形态 → 地球 → 切换主题（没有农场入口那枚）',
  JSON.stringify(s.icons) === JSON.stringify(['登录', '卡片形态', '隐藏节点地球', '切换主题']), JSON.stringify(s.icons))
check('控制台无异常', errors.length === 0, errors.join(' | '))
await shot('01-live-desktop.png')
await shotPanel('00-panel.png')

console.log('\n=== 二、空闲自转与重画节奏 ===')
await js(`(() => {
  window.__ticks = 0;
  const land = document.querySelector('.globe-land');
  window.__mo = new MutationObserver(() => { window.__ticks++ });
  window.__mo.observe(land, { attributes: true, attributeFilter: ['d'] });
  return true;
})()`)
const captionBefore = (await js(READ) && JSON.parse(await js(READ)).caption)
await send('Performance.enable')
const m1 = (await send('Performance.getMetrics')).result.metrics
await sleep(3000)
const m2 = (await send('Performance.getMetrics')).result.metrics
const ticks = await js('(window.__mo.disconnect(), window.__ticks)')
const after = JSON.parse(await js(READ))
const metric = (m, n) => m.find((x) => x.name === n)?.value ?? 0
const busy = (metric(m2, 'TaskDuration') - metric(m1, 'TaskDuration')) / 3
const lonOf = (c) => Number((c || '').replace('ORTHOGRAPHIC · ', '').split('°')[0])
check('3 秒里地球真的在转（经度变了 5° 以上）', Math.abs(lonOf(after.caption) - lonOf(captionBefore)) >= 5, `${captionBefore} → ${after.caption}`)
check('重画节奏跟着档位（medium 64ms → 10~25 张/秒）', ticks >= 30 && ticks <= 75, `3 秒 ${ticks} 张 ≈ ${(ticks / 3).toFixed(1)}/秒`)
const narrowHint = s.atlas.w < 900 ? '（这一趟是桌面宽度）' : ''
console.log(`  INFO  本机主线程占用：自转 3 秒里忙了 ${(busy * 100).toFixed(1)}% ${narrowHint}`)
check('自转不会把主线程占满', busy < 0.5, `${(busy * 100).toFixed(1)}%`)

console.log('\n=== 三、点地区：飞过去 + 钉住 + 只留下该地区的机器 ===')
const clicked = await js(`(() => {
  const rows = [...document.querySelectorAll('.globe-reg')];
  const hit = rows.find((b) => b.textContent.indexOf('Tokyo') >= 0);
  if (!hit) return null;
  hit.click();
  return hit.textContent;
})()`)
await sleep(600)
const filtered = JSON.parse(await js(READ))
check('点的是东京那一行', String(clicked).indexOf('Tokyo') >= 0, String(clicked))
check('★ 下面的列表只剩该地区的机器（3 台）', filtered.cards === 3, `${filtered.cards} 张卡片`)
check('★ 那一行被标成选中（其余都没选中）', filtered.regs.filter((r) => r.on).length === 1 && filtered.regs.find((r) => r.text.indexOf('Tokyo') >= 0)?.on === true, JSON.stringify(filtered.regs.filter((r) => r.on)))
check('侧栏标题变成「地区 · 已定位」', filtered.sideTitle === '地区 · 已定位', filtered.sideTitle)
// ★ 桌面（1440）上地区行是**原来的紧凑高度**：2026-10-07 站长看过桌面之后要求「改回原来那样」——
//   撑到 32 只留给窄屏（≤899px，手指操作）。这里钉住桌面这一支，免得哪天又全局撑高。
const rowH = await js(`Math.round(document.querySelector('.globe-reg').getBoundingClientRect().height)`)
check('桌面地区行是紧凑高度（≤24px；撑高只留给窄屏）', rowH <= 24, `${rowH}px`)
check('地球上多了一枚定位标记', filtered.selected === 1, `${filtered.selected}`)
check('视角飞过去了（文案里的经度接近东京 139.7°E）', Math.abs(lonOf(filtered.caption) - 140) <= 1, filtered.caption)
check('钉住之后不再自转', (await (async () => {
  const a = JSON.parse(await js(READ)).caption
  await sleep(900)
  return a === JSON.parse(await js(READ)).caption
})()) === true, filtered.caption)
await shot('02-live-region.png')

// ★ 地区筛选进地址栏（2026-10-12 的创意项）：`?region=` 落进 URL —— 刷新、收藏、分享
//   都带着这一屏；popstate 也会把它读回来（见 App 的 onPop）。
const regUrl = String(await js('location.pathname + location.search'))
check('★ 选了地区：地址栏带上了 region 参数', regUrl.startsWith('/?') && decodeURIComponent(regUrl).includes('region='), regUrl)
// 刷新等待要靠「新文档」标记判定，不能只看 cards===3（旧文档里也已经是 3 张，首轮就假通过）。
await js(`window.__preReload = 1; true`)
await send('Page.reload')
let regAfter = null
for (let i = 0; i < 16; i++) {
  await sleep(280)
  try {
    if (await js('window.__preReload === 1')) continue
    regAfter = JSON.parse(await js(READ))
  } catch { continue }
  if (regAfter && regAfter.cards === 3 && regAfter.regs.find((r) => r.text.indexOf('Tokyo') >= 0)?.on) break
}
check('★ 刷新之后：地区选择原样复原（那一行仍选中、列表仍只剩 3 台）',
  !!regAfter && regAfter.cards === 3 && regAfter.regs.find((r) => r.text.indexOf('Tokyo') >= 0)?.on === true,
  JSON.stringify({ cards: regAfter?.cards, url: await js('location.search') }))

await js(`(() => { const b = [...document.querySelectorAll('.globe-reg')].find((x) => x.textContent.indexOf('Tokyo') >= 0); b.click(); return true })()`)
await sleep(500)
const back = JSON.parse(await js(READ))
check('再点一次同一行 = 取消筛选', back.cards === 7 && back.selected === 0 && back.zones[0]?.on === true && back.regs.every((r) => !r.on) && back.sideTitle === '地区', JSON.stringify({ cards: back.cards, selected: back.selected, title: back.sideTitle }))
check('★ 取消后地球回到初始机位（80°E 30°N 附近，不是停在东京那一面）', Math.abs(lonOf(back.caption) - 80) <= 8 && / 30°N /.test(back.caption), back.caption)
// 取消筛选之后地址栏也回到干净（region 参数消失）。
const regClean = String(await js('location.search'))
check('★ 取消地区筛选：地址栏回到干净的 /（参数消失）', regClean === '', JSON.stringify(regClean))
check('取消之后又转起来了', await (async () => {
  const a = JSON.parse(await js(READ)).caption
  await sleep(1200)
  return JSON.parse(await js(READ)).caption !== a
})())

// ★ 选地区后点「全部」（而不是再点同一行）：筛选取消之外，地球同样要回正并继续自转。
{
  await js(`(() => { const b = [...document.querySelectorAll('.globe-reg')].find((x) => x.textContent.indexOf('Tokyo') >= 0); b.click(); return true })()`)
  await sleep(600)
  const onTokyo = JSON.parse(await js(READ))
  check('（前置）选东京后视角在东京那一面', onTokyo.cards === 3 && Math.abs(lonOf(onTokyo.caption) - 140) <= 1, onTokyo.caption)
  await js(`(() => { document.querySelector('.globe-reg-all').click(); return true })()`)
  await sleep(220)
  const all = JSON.parse(await js(READ))
  check('★ 点「全部」：列表恢复全部、选中的回到「全部」那一格', all.cards === 7 && all.selected === 0 && all.zones[0]?.on === true && all.regs.every((r) => !r.on) && all.sideTitle === '地区', JSON.stringify({ cards: all.cards, selected: all.selected, title: all.sideTitle }))
  check('★ 点「全部」：地球回到初始机位（80°E 30°N 附近）', Math.abs(lonOf(all.caption) - 80) <= 8 && / 30°N /.test(all.caption), all.caption)
  await sleep(900)
  const again = JSON.parse(await js(READ))
  check('点「全部」回正后又自转起来', again.caption !== all.caption, `${all.caption} → ${again.caption}`)
}

// ★关掉地球时，地区筛选要跟着清掉：地区那列长在地球里，地球一藏就**没地方点「取消」**，
//   列表会一直只剩那个地区的机器，看着像站点坏了（这一条就是防这个的回归）。
{
  await js(`(() => { const b = [...document.querySelectorAll('.globe-reg')].find((x) => x.textContent.indexOf('Tokyo') >= 0); b.click(); return true })()`)
  await sleep(500)
  const pinned = JSON.parse(await js(READ))
  check('（前置）先选中东京：列表只剩 3 台', pinned.cards === 3, `${pinned.cards} 张卡片`)
  await js(`(() => { document.querySelector('.globe-toggle').click(); return true })()`)
  await sleep(500)
  const hidden = JSON.parse(await js(READ))
  check('★ 关掉地球：地区筛选跟着清掉（夹具回到全部 7 台，不是只剩东京那 3 台）',
    hidden.panel === false && hidden.cards === 7, `panel=${hidden.panel} / 卡片 ${hidden.cards}`)
  await js(`(() => { document.querySelector('.globe-toggle').click(); return true })()`)
  await sleep(700)
  const back = JSON.parse(await js(READ))
  check('再打开地球：回到「全部」，没把刚才那次筛选记回来',
    back.panel === true && back.cards === 7 && back.zones[0]?.on === true, `panel=${back.panel} / 卡片 ${back.cards} / 首格选中 ${back.zones[0]?.on}`)
}

console.log('\n=== 三点五、洲筛选：一洲收窄列表与地区，再点取消 ===')
{
  const clickZone = (text) => js(`(() => {
    const b = [...document.querySelectorAll('.globe-zone')].find((x) => (x.textContent || '').trim() === ${JSON.stringify(text)});
    if (!b) return false;
    b.click();
    return true;
  })()`)
  const clickReg = (text) => js(`(() => {
    const b = [...document.querySelectorAll('.globe-reg')].find((x) => x.textContent.indexOf(${JSON.stringify(text)}) >= 0);
    if (!b) return false;
    b.click();
    return true;
  })()`)
  const hintSum = (t) => (String(t ?? '').match(/\d+/g) || []).reduce((sum, n) => sum + Number(n), 0)

  check('点得到「北美」那一洲', (await clickZone('北美')) === true)
  await sleep(500)
  const na = JSON.parse(await js(READ))
  check('★ 选北美：列表只剩那一洲的机器（3 台：圣何塞 2 + 阿什本 1）', na.cards === 3, `${na.cards} 张卡片`)
  check('★ 选北美：地区列表只剩北美的两行',
    JSON.stringify(na.regs.map((r) => [r.text, r.count])) === JSON.stringify([['San Jose', 2], ['Ashburn', 1]]),
    JSON.stringify(na.regs.map((r) => [r.text, r.count])))
  check('★ 洲筛选条：北美那格按下、全部那格松开',
    na.zones.find((z) => z.text === '北美')?.on === true && na.zones[0]?.on === false,
    JSON.stringify(na.zones.map((z) => [z.text, z.on])))
  check('★ 选洲后侧栏的正面/背面合计只数这一洲（合计 3）', hintSum(na.sideHint) === 3, `${na.sideHint}`)
  const naUrl = String(await js('location.pathname + location.search'))
  check('★ 选了洲：地址栏带上了 continent 参数', naUrl.startsWith('/?') && decodeURIComponent(naUrl).includes('continent=namerica'), naUrl)
  await js(`window.__preReload = 1; true`)
  await send('Page.reload')
  let naAfter = null
  for (let i = 0; i < 16; i++) {
    await sleep(280)
    try {
      if (await js('window.__preReload === 1')) continue
      naAfter = JSON.parse(await js(READ))
    } catch { continue }
    if (naAfter && naAfter.cards === 3) break
  }
  check('★ 刷新之后：洲筛选原样复原（北美仍按下、列表仍剩 3 台）',
    !!naAfter && naAfter.cards === 3 && naAfter.zones.find((z) => z.text === '北美')?.on === true,
    JSON.stringify({ cards: naAfter?.cards, url: await js('location.search') }))

  check('点得到「亚洲」那一洲', (await clickZone('亚洲')) === true)
  await sleep(400)
  const asia = JSON.parse(await js(READ))
  check('★ 换洲：列表换成亚洲那 3 台（东京 ×3）', asia.cards === 3, `${asia.cards} 张卡片`)
  check('★ 换洲：地区列表只剩东京一行',
    JSON.stringify(asia.regs.map((r) => [r.text, r.count])) === JSON.stringify([['Tokyo', 3]]),
    JSON.stringify(asia.regs.map((r) => [r.text, r.count])))
  check('★ 换洲：亚洲按下、北美松开',
    asia.zones.find((z) => z.text === '亚洲')?.on === true && asia.zones.find((z) => z.text === '北美')?.on === false,
    JSON.stringify(asia.zones.map((z) => [z.text, z.on])))
  check('★ 换洲：只压暗非本洲的针（不压暗东京，压暗的是欧洲/北美那几枚）',
    asia.dimRegions.length > 0 && asia.dimRegions.length === asia.dimPins && asia.dimRegions.every((r) => !r.startsWith('JP')),
    JSON.stringify(asia.dimRegions))
  // 未聚焦/未悬停时压暗必须真的生效（不能只挂一个 data 属性糊弄）：亮 .28 / 暗 .22。
  const dimOp = JSON.parse(await js(`(() => {
    const g = document.querySelector('.globe-pin-group[data-zone-dim="1"]');
    if (!g) return JSON.stringify(null);
    const light = getComputedStyle(g).opacity;
    // 加 .dark 量暗色值时先关掉 opacity 过渡（.18s）：否则读到的是过渡起点 .28 而不是 .22。
    const h = document.documentElement; const prev = g.style.transition;
    g.style.transition = 'none'; h.classList.add('dark');
    const dark = getComputedStyle(g).opacity;
    h.classList.remove('dark'); g.style.transition = prev;
    return JSON.stringify({ light, dark, region: (g.querySelector('.hit') || {}).getAttribute ? g.querySelector('.hit').getAttribute('data-region') : '' });
  })()`))
  check('★ 未热的压暗针实测变暗（亮 0.28 / 暗 0.22 —— 删掉那条 CSS 就会红）',
    !!dimOp && Math.abs(Number(dimOp.light) - 0.28) < 0.015 && Math.abs(Number(dimOp.dark) - 0.22) < 0.015,
    JSON.stringify(dimOp))
  // 压暗只针对「不热的针」：聚焦/悬停那枚要亮回来（否则焦点环停在 0.28 几乎看不见）。
  // 轮询而不是固定 sleep：opacity 过渡 .18s + 自转可能把针转走，重负载下给足 1.8s。
  let dimFocus = await js(`(() => { const g = document.querySelector('.globe-pin-group[data-zone-dim="1"]'); const hit = g && g.querySelector('.hit'); if (!hit) return 'no-hit'; hit.focus(); return document.activeElement === hit ? 'ok' : 'no-focus' })()`)
  let dimHot = null
  for (let i = 0; i < 12; i++) {
    await sleep(150)
    dimHot = JSON.parse(await js(`(() => { const g = document.querySelector('.globe-pin-group[data-zone-dim="1"]'); return JSON.stringify({ hot: g ? g.getAttribute('data-hot') : null, op: g ? getComputedStyle(g).opacity : null }) })()`))
    if (dimFocus === 'ok' && dimHot && dimHot.hot === '1' && Number(dimHot.op) === 1) break
    dimFocus = await js(`(() => { const g = document.querySelector('.globe-pin-group[data-zone-dim="1"]'); const hit = g && g.querySelector('.hit'); if (!hit) return 'no-hit'; hit.focus(); return document.activeElement === hit ? 'ok' : 'no-focus' })()`)
  }
  check('★ 聚焦压暗的针会亮回全不透明（data-zone-dim 不盖过 data-hot）', dimFocus === 'ok' && dimHot?.hot === '1' && Number(dimHot?.op) === 1, `${dimFocus} / ${JSON.stringify(dimHot)}`)
  await js(`(() => { const a = document.activeElement; if (a && typeof a.blur === 'function') a.blur(); return true })()`)
  await sleep(300)
  check('★ 换洲：地址栏里的 continent 换成 asia', decodeURIComponent(String(await js('location.search'))).includes('continent=asia'), String(await js('location.search')))

  check('点得到东京那一行', (await clickReg('Tokyo')) === true)
  await sleep(500)
  const tok = JSON.parse(await js(READ))
  check('★ 洲 + 地区两层叠加：东京行按下、亚洲那格还按着',
    tok.cards === 3 && tok.regs.find((r) => r.text.indexOf('Tokyo') >= 0)?.on === true && tok.zones.find((z) => z.text === '亚洲')?.on === true,
    JSON.stringify({ cards: tok.cards, title: tok.sideTitle }))
  const tokSearch = decodeURIComponent(String(await js('location.search')))
  check('★ 两层筛选都进地址栏（continent=asia 且 region=…）', tokSearch.includes('continent=asia') && tokSearch.includes('region='), tokSearch)

  await clickReg('Tokyo')
  await sleep(400)
  const tokOff = JSON.parse(await js(READ))
  check('再点东京那一行 = 只取消地区、洲还按着（还是亚洲那 3 台）',
    tokOff.cards === 3 && tokOff.regs.find((r) => r.text.indexOf('Tokyo') >= 0)?.on === false && tokOff.zones.find((z) => z.text === '亚洲')?.on === true,
    JSON.stringify({ cards: tokOff.cards, title: tokOff.sideTitle }))

  await clickReg('Tokyo')
  await sleep(400)
  await clickZone('欧洲')
  await sleep(400)
  const eu = JSON.parse(await js(READ))
  check('★ 从「亚洲+东京」换去欧洲：地区筛选一起清掉，只剩欧洲那 1 台',
    eu.cards === 1 && eu.regs.length === 1 && eu.regs[0].text === 'Frankfurt am Main' && eu.zones.find((z) => z.text === '欧洲')?.on === true && eu.regs.every((r) => !r.on),
    JSON.stringify({ cards: eu.cards, rows: eu.regs.map((r) => [r.text, r.on]), title: eu.sideTitle }))
  check('★ 换洲时原先钉住的视角回正（80°E 30°N 附近）', Math.abs(lonOf(eu.caption) - 80) <= 8 && / 30°N /.test(eu.caption), eu.caption)

  await clickZone('欧洲')
  await sleep(400)
  const off = JSON.parse(await js(READ))
  check('再点一次已选的洲 = 取消筛选（回到全部 7 台 / 4 行）',
    off.cards === 7 && off.regs.length === 4 && off.zones[0]?.on === true && off.zones.every((z, i) => i === 0 || !z.on),
    JSON.stringify({ cards: off.cards, zones: off.zones.map((z) => [z.text, z.on]) }))
  check('★ 取消洲筛选：地址栏回到干净的 /', String(await js('location.search')) === '', JSON.stringify(String(await js('location.search'))))

  await clickZone('欧洲')
  await sleep(300)
  await js(`(() => { document.querySelector('.globe-reg-all').click(); return true })()`)
  await sleep(300)
  const cleared = JSON.parse(await js(READ))
  check('★ 点「全部」：洲 + 地区一起清掉、回到 7 台与 4 行', cleared.cards === 7 && cleared.zones[0]?.on === true && cleared.regs.length === 4 && cleared.regs.every((r) => !r.on), JSON.stringify({ cards: cleared.cards, regs: cleared.regs.length }))

  // ★ 关地球时洲筛选也要跟着清掉（不然列表一直被筛着、取消入口却跟着地球没了）。
  await clickZone('亚洲')
  await sleep(400)
  const preHideZ = JSON.parse(await js(READ))
  check('（前置）选了亚洲：列表只剩 3 台', preHideZ.cards === 3, `${preHideZ.cards} 张卡片`)
  await js(`(() => { document.querySelector('.globe-toggle').click(); return true })()`)
  await sleep(500)
  const hidZ = JSON.parse(await js(READ))
  check('★ 关掉地球：洲筛选跟着清掉（回到全部 7 台）', hidZ.panel === false && hidZ.cards === 7, `panel=${hidZ.panel} / 卡片 ${hidZ.cards}`)
  await js(`(() => { document.querySelector('.globe-toggle').click(); return true })()`)
  await sleep(600)
  const backZ = JSON.parse(await js(READ))
  check('再打开地球：洲筛选没记回来（首格「全部」选中、仍是 7 台）', backZ.panel === true && backZ.cards === 7 && backZ.zones[0]?.on === true, JSON.stringify({ cards: backZ.cards, zones: backZ.zones.map((z) => z.on) }))

  await js(`window.__preNav = 1; true`)
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/?continent=africa` })
  let bogus = null
  for (let i = 0; i < 24; i++) {
    await sleep(250)
    try {
      if (await js('window.__preNav === 1')) continue
      bogus = JSON.parse(await js(READ))
    } catch { continue }
    if (bogus && bogus.panel && bogus.zones.length === 4) break
  }
  check('地址栏里悬空的洲键（这份夹具没有非洲）回落「全部」，不把列表筛死',
    bogus?.cards === 7 && bogus?.zones[0]?.on === true, JSON.stringify({ cards: bogus?.cards, search: await js('location.search') }))
}

console.log('\n=== 四、拖拽：转地球、不误开机器 ===')
const box = await js(`(() => { const r = document.querySelector('.globe-atlas').getBoundingClientRect(); return JSON.stringify({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }) })()`)
const b = JSON.parse(box)
const midX = b.x + Math.round(b.w / 2)
const midY = b.y + Math.round(b.h / 2)
const beforeDrag = JSON.parse(await js(READ)).caption
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: midX, y: midY, button: 'left', buttons: 1, clickCount: 1 })
for (let i = 1; i <= 6; i++) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: midX + i * 25, y: midY, button: 'left', buttons: 1 })
  await sleep(30)
}
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: midX + 150, y: midY, button: 'left', buttons: 0, clickCount: 1 })
await sleep(200)
const dragged = JSON.parse(await js(READ))
check('★ 拖 150px 就把视角转走了（0.48°/px ≈ 72°）', Math.abs(lonOf(dragged.caption) - lonOf(beforeDrag)) >= 40 && Math.abs(lonOf(dragged.caption) - lonOf(beforeDrag)) <= 100,
  `${beforeDrag} → ${dragged.caption}`)
check('★ 拖拽没有顺手打开某台机器（URL 还在列表）', dragged.url === '/', dragged.url)
check('拖拽态收尾了（光标回到 grab）', dragged.atlas?.cursor === 'grab', dragged.atlas?.cursor)
check('拖完继续自转（拖拽不钉住）', await (async () => {
  const a = JSON.parse(await js(READ)).caption
  await sleep(1200)
  return JSON.parse(await js(READ)).caption !== a
})())

console.log('\n=== 五、点针打开那台机器 ===')
const pin = await js(`(() => {
  const hit = document.querySelector('.hit');
  if (!hit) return null;
  const r = hit.getBoundingClientRect();
  return JSON.stringify({ id: hit.getAttribute('data-node'), x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) });
})()`)
const p = JSON.parse(pin)
// ★2026-12-20：命中圆半径随容器缩放换算，屏幕上至少 24px 直径（原先 r=9：1440 只有 21px、
//   390 只有 13.9px，近邻针 3px / 1px 间距时根本选不准）。
check('命中圆有手指点得中的尺寸（屏幕直径 ≥24px）', p.w >= 24 && p.h >= 24, `${p.w}×${p.h}`)
// 点之前先记下那个像素上最顶上是谁：`hit` 才对（地球本身、标签、引线都是 pointer-events: none，
// 只有命中圆吃指针）。点不动机器时，这条 INFO 是第一现场。
console.log(`  INFO  该像素上是 ${await js(`(() => { const el = document.elementFromPoint(${p.x}, ${p.y}); return el ? (el.getAttribute('class') || el.tagName) : 'none' })()`)}`)
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: 1 })
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', buttons: 0, clickCount: 1 })
await sleep(700)
const opened = JSON.parse(await js(READ))
check('★ 点针进得去那台机器的详情页', opened.url === `/node/${p.id}`, `${opened.url} 期望 /node/${p.id}`)
// 光比 URL 不够：详情页整页崩掉时 URL 也照样变（pushState 在渲染之前）。比它真的画出来了。
const detailText = String(await js('document.body.innerText')).slice(0, 200)
check('  详情页真的画出来了（不是整页空白）', detailText.length > 40 && /CPU|内存/.test(detailText), JSON.stringify(detailText.slice(0, 60)))
await js(`(() => { history.pushState({}, '', '/'); location.reload(); return true })()`)
await sleep(800)
const backList = JSON.parse(await js(READ) ?? '{}')
check('回到列表页地球还在（不是一次性组件）', backList.panel === true, JSON.stringify(backList.panel))

console.log('\n=== 五点五、点那行名字（标签）打开对应机器 ===')
// 挑一个**完全落在 SVG 盒子内**的可见标签，并用 elementFromPoint 看它中心像素上是不是它自己
// （挑「点得中」的那个做点击用例；旧构建上标签是 pointer-events: none，一个都点不中）。
// ★ 这个辅助直接写在模板字符串里，别塞反引号、别塞 ${} —— 就一段朴素表达式。
const pickLabel = `(() => {
  const svg = document.querySelector('.globe-atlas svg');
  if (!svg) return null;
  const box = svg.getBoundingClientRect();
  const all = [...svg.querySelectorAll('.globe-label')];
  let fallback = null;
  for (const t of all) {
    const r = t.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    if (r.left < box.left || r.right > box.right || r.top < box.top || r.bottom > box.bottom) continue;
    const cx = Math.round(r.x + r.width / 2), cy = Math.round(r.y + r.height / 2);
    const el = document.elementFromPoint(cx, cy);
    const self = el === t || (el && t.contains(el));
    const g = t.closest('g');
    const ti = g ? g.querySelector('title') : null;
    const info = { text: t.textContent, node: t.getAttribute('data-node'), x: cx, y: cy, w: Math.round(r.width), h: Math.round(r.height), pe: getComputedStyle(t).pointerEvents, cursor: getComputedStyle(t).cursor, title: ti ? ti.textContent : null, self: !!self };
    if (self) return JSON.stringify(info);
    if (!fallback) fallback = info;
  }
  return fallback ? JSON.stringify(fallback) : null;
})()`
const waitLabel = async () => {
  for (let i = 0; i < 12; i++) {
    const raw = await js(pickLabel)
    if (raw) return JSON.parse(raw)
    await sleep(300)
  }
  return null
}
const L1 = await waitLabel()
check('自检：找得到一个完整可见的标签', L1 !== null, L1 ? `「${L1.text}」` : '没有可见标签')
check('★ 标签带 data-node（点它认得出是哪台机器）', L1?.node != null, `data-node=${L1?.node}`)
check('★ 标签吃指针（pointer-events 不再被一刀切成 none）', L1?.pe !== 'none', `pointer-events=${L1?.pe} cursor=${L1?.cursor}`)
check('标签有悬停提示（所在那一组的 title 里有「打开」）', /打开/.test(L1?.title ?? ''), JSON.stringify(L1?.title ?? null))
check('★ 标签中心那一点真的落在标签自己身上（没被别的东西盖住）', L1?.self === true)
// 命中区够不够：在整行盒里均匀采样 10 点，至少 8 点得落在标签自己身上
// （文字只有 ~11px 高，命中区要是缩成字形细缝，鼠标勉强、手机就点不着了）。
const spread = await js(`(() => {
  const svg = document.querySelector('.globe-atlas svg');
  let t = null;
  for (const el of svg.querySelectorAll('.globe-label')) { if (el.getAttribute('data-node') === '${L1?.node ?? ''}') { t = el; break } }
  if (!t) return null;
  const r = t.getBoundingClientRect();
  const pts = [
    [r.left + 1.5, r.top + 1.5], [r.right - 1.5, r.top + 1.5],
    [r.left + 1.5, r.bottom - 1.5], [r.right - 1.5, r.bottom - 1.5],
    [r.left + r.width / 2, r.top + 1.5], [r.left + r.width / 2, r.bottom - 1.5],
    [r.left + 1.5, r.top + r.height / 2], [r.right - 1.5, r.top + r.height / 2],
    [r.left + r.width / 4, r.top + 1.5], [r.left + r.width * 3 / 4, r.bottom - 1.5],
  ];
  let hit = 0;
  for (const p of pts) { const el = document.elementFromPoint(Math.round(p[0]), Math.round(p[1])); if (el === t) hit++; }
  return String(hit);
})()`)
check('★ 整行都点得着（盒内采样 10 点至少 8 点命中它自己）', Number(spread) >= 8, `命中 ${spread}/10`)
if (L1?.self) {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: L1.x, y: L1.y, button: 'left', buttons: 1, clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: L1.x, y: L1.y, button: 'left', buttons: 0, clickCount: 1 })
  await sleep(700)
}
const byLabel = JSON.parse(await js(READ))
check('★ 点标签进得去**它对应的那台**（URL = /node/<data-node>）', L1?.node != null && byLabel.url === `/node/${L1.node}`, `${byLabel.url} 期望 /node/${L1?.node}`)
check('  详情页真的画出来了（不是整页空白）', /CPU|内存/.test(String(await js('document.body.innerText')).slice(0, 200)))
await js(`(() => { history.pushState({}, '', '/'); location.reload(); return true })()`)
await sleep(900)

console.log('\n=== 五点七、针的键盘可达（Tab 到针、Enter 打开；2026-10-12 的创意项） ===')
// 每一枚命中圆都是一枚真焦点（tabIndex=0 + role=button + aria-label），地球不再整块
// 对读屏隐藏；装饰件（标签文字、台数角标）标掉 aria-hidden，不重复播报。
const kbd = JSON.parse((await js(`(() => {
  const svg = document.querySelector('.globe-atlas svg');
  if (!svg) return 'null';
  const hits = [...svg.querySelectorAll('.hit')];
  return JSON.stringify({
    ariaHidden: svg.getAttribute('aria-hidden'), group: svg.getAttribute('role'), ariaLabel: svg.getAttribute('aria-label'),
    n: hits.length,
    // ★roving tabindex（2026-11-21 三审）：整颗地球只留**一个** Tab 停靠点，针之间用方向键走。
    //   原先每枚针都是 tabIndex=0，100 台的机群要按 100 次 Tab 才能走到下面的列表 ——
    //   「每一枚都能 Tab 到」这件事本身正是问题，所以判据从「全都 =0」改成「恰好一枚 =0、
    //   其余 -1，并且每枚都是 role=button + 「打开 …」」。
    roving: hits.filter((h) => h.getAttribute('tabindex') === '0').length,
    restMinus1: hits.every((h) => h.getAttribute('tabindex') === '0' || h.getAttribute('tabindex') === '-1'),
    allSemantic: hits.every((h) => h.getAttribute('role') === 'button' && (h.getAttribute('aria-label') || '').startsWith('打开')),
    firstLabel: hits[0] ? hits[0].getAttribute('aria-label') : null,
    labelsHidden: [...svg.querySelectorAll('.globe-label')].every((t) => t.getAttribute('aria-hidden') === 'true'),
    countsHidden: [...svg.querySelectorAll('.globe-count')].every((t) => t.getAttribute('aria-hidden') === 'true'),
  });
})()`)) ?? 'null') ?? {}
check('★ 地球整块不再对读屏隐藏（role=group + 「节点地球」的名字）',
  kbd.ariaHidden === null && kbd.group === 'group' && !!kbd.ariaLabel,
  JSON.stringify({ ariaHidden: kbd.ariaHidden, group: kbd.group, label: kbd.ariaLabel }))
check('★ 每一枚针都是真按钮（role=button + 「打开 …」的 aria-label）',
  kbd.n > 0 && kbd.allSemantic, `${kbd.n} 枚，首枚 label=${JSON.stringify(kbd.firstLabel)}`)
check('★ roving tabindex：整颗地球只占 1 个 Tab 停靠点（不是每枚针一个）',
  kbd.roving === 1 && kbd.restMinus1, `tabindex=0 的 ${kbd.roving} 枚 / 共 ${kbd.n} 枚`)
// 方向键要能把焦点挪到下一枚针上（roving 的另一半：不只是「少一个停靠点」，还得走得动）。
const rove = await js(`(() => {
  const hits = [...document.querySelectorAll('.globe-atlas svg .hit')];
  if (hits.length < 2) return 'null';
  hits[0].focus();
  const before = document.activeElement?.getAttribute('data-index');
  hits[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  return new Promise((r) => setTimeout(() => r(JSON.stringify({
    before, after: document.activeElement?.getAttribute('data-index'),
    zero: [...document.querySelectorAll('.globe-atlas svg .hit')].filter((h) => h.getAttribute('tabindex') === '0').length,
  })), 120));
})()`)
const rv = (() => { try { return JSON.parse(rove) } catch { return {} } })()
check('★ 方向键把焦点挪到下一枚针（roving 走得动）',
  rv.after != null && rv.after !== rv.before && rv.zero === 1,
  `${rv.before} → ${rv.after}，tabindex=0 剩 ${rv.zero} 枚`)
check('装饰件不重复播报（标签文字与台数角标都 aria-hidden）', kbd.labelsHidden && kbd.countsHidden,
  `标签 ${kbd.labelsHidden} 角标 ${kbd.countsHidden}`)
// 走到第一枚针上按 Enter：焦点环（.hit:focus-visible 的描边）应当画出来，Enter 进它的详情页。
const firstId = await js(`(() => { const h = document.querySelector('.globe-atlas svg .hit'); if (!h) return null; h.focus(); return document.activeElement === h ? h.getAttribute('data-node') : null })()`)
check('（前置）能把焦点放到那枚针上', firstId != null, `data-node=${firstId}`)
const ring = await js(`(() => { const h = document.querySelector('.globe-atlas svg .hit'); const cs = getComputedStyle(h); return JSON.stringify({ w: cs.strokeWidth, s: cs.stroke }) })()`)
const ringOk = (() => { try { const r = JSON.parse(ring); return r.w === '1.5px' && r.s !== 'none' } catch { return false } })()
check('★ 焦点环画出来了（命中圆描边切到 1.5px 的前景色）', ringOk, ring)
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
await sleep(700)
const kbdOpen = JSON.parse(await js(READ))
check('★ Enter 打开那枚针对应的机器（URL = /node/<data-node>）',
  firstId != null && kbdOpen.url === `/node/${firstId}`, `${kbdOpen.url} 期望 /node/${firstId}`)
check('  详情页真的画出来了（不是整页空白）', /CPU|内存/.test(String(await js('document.body.innerText')).slice(0, 200)))
await js(`(() => { history.pushState({}, '', '/'); location.reload(); return true })()`)
await sleep(900)

// 从标签上按下再拖：和从针上拖一样 —— 转地球、不误开（标签不能把手势吃掉）。
const L2 = await waitLabel()
const capBefore = JSON.parse(await js(READ)).caption
if (L2) {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: L2.x, y: L2.y, button: 'left', buttons: 1, clickCount: 1 })
  for (let i = 1; i <= 5; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: L2.x - i * 20, y: L2.y, button: 'left', buttons: 1 })
    await sleep(30)
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: L2.x - 100, y: L2.y, button: 'left', buttons: 0, clickCount: 1 })
  await sleep(300)
}
const byLabelDrag = JSON.parse(await js(READ))
check('★ 从标签上拖拽：转地球、不误开机器', byLabelDrag.url === '/' && byLabelDrag.caption !== capBefore, `${byLabelDrag.url} / ${capBefore} → ${byLabelDrag.caption}`)

console.log('\n=== 六、顶栏开关：关掉、刷新还记得、再打开 ===')
await js(`document.querySelector('.globe-toggle').click()`)
await sleep(400)
const off = JSON.parse(await js(READ))
check('★ 关掉后面板整个不挂载', off.panel === false, JSON.stringify(off.panel))
check('开关本身还在（不然就再也开不回来了）', off.toggle?.pressed === 'false' && off.toggle?.title === '显示节点地球', JSON.stringify(off.toggle))
check('选择记在他自己的浏览器里', off.stored === '0', String(off.stored))
check('关掉后下面那张列表照旧是 7 张卡片', off.cards === 7, `${off.cards}`)
await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` })
await sleep(1200)
const reloaded = JSON.parse(await js(READ))
check('★ 刷新之后仍然是关着的', reloaded.panel === false && reloaded.stored === '0', `${reloaded.panel} / ${reloaded.stored}`)
await js(`document.querySelector('.globe-toggle').click()`)
await sleep(400)
const on = JSON.parse(await js(READ))
// ★ 2026-10-07 起站点设置里有了「节点地球」开关：访客点回**与站长那一档相同**的档位时，
// 记录会被删掉（= 重新跟着站长走，与卡片形态同一套口径）。这个桩里站长那档是「开」（默认），
// 所以点回来之后 localStorage 里**没有**这个键、面板照旧显示。
check('再点一下就回来了（与站长那档相同，记录被清掉＝重新跟着站长走）',
  on.panel === true && on.stored === null, `${on.panel} / ${on.stored}`)

console.log(`\n=== 七、${FLEET.length} 台的合成机群（两摞标签都排满、有离线机器、有一个超长名字） ===`)
fleet = FLEET
s = await open()
check('面板照常', s.panel === true)
const many = s.hits
check('每台看得见的机器都排上了（针 = 引线 = 标签 = 命中圆）', s.pins === many && s.stems === many && s.labels === many && s.hits === many, `针 ${s.pins} / 引线 ${s.stems} / 字 ${s.labels} / 命中圆 ${s.hits}`)
check('★ 标签还是不压地球', s.labelMinDist > 92, `${Math.round(s.labelMinDist)}`)
check('★ 两摞都排得整整齐齐（互不重叠、都在画布内）', (() => {
  for (const side of ['L', 'R']) {
    const ys = s.labelY.filter((_, i) => s.labelSide[i] === side)
    if (new Set(ys).size !== ys.length) return false
    if (!ys.every((y) => y >= 12 && y <= 204)) return false
  }
  return true
})(), JSON.stringify(s.labelY))
check('★ 岸线依旧一条都没翻到正面', s.coastOutside === 0, `${s.coastOutside}`)
check('地区列表把 26 台分完（引线抽样与公式一致）', s.links === expectLinks(s.hitData), `${s.links} vs ${expectLinks(s.hitData)}`)
check(`没国家的机器不上地球（${FLEET.length} 台里 ${LOCATED} 台有落点，但"全部"仍是 ${FLEET.length}）`,
  s.zones[0]?.count === FLEET.length, JSON.stringify(s.zones[0]))
check('★ 地区按台数从多到少（结构不变式，不写死某一套数据）',
  s.regs.every((r, i, arr) => i === 0 || arr[i - 1].count >= r.count),
  JSON.stringify(s.regs.slice(0, 5).map((r) => [r.text, r.count])))
check('地区台数合计 = 有落点的台数（没落点的不进地区列表，但仍然算在「全部」里）',
  s.regs.reduce((sum, r) => sum + r.count, 0) === LOCATED, `${s.regs.reduce((sum, r) => sum + r.count, 0)} / ${LOCATED}`)
// ★ 回归：站长截图里「🇭🇰 HK 3 ｜ 🇭🇰 Hong Kong 3」并排出现 —— 同一个地方两行、两面一样的旗。
//   根因：移植时漏了上游 `fallbackCity` 的国家级兜底城名 —— 名字里带城市线索的 HK 落
//   `HK · Hong Kong`，没带的落裸 `HK`。这份夹具正是 2 台不带 + 3 台带 —— 修好后**只能有一行**。
check('★ 一个 HK 只有一行（带线索与不带线索不再裂成「HK」+「Hong Kong」两行）',
  s.regs.filter((r) => r.text === 'Hong Kong').length === 1 && s.regs.find((r) => r.text === 'Hong Kong')?.count === 5 && !s.regs.some((r) => r.text === 'HK'),
  JSON.stringify(s.regs.map((r) => [r.text, r.count])))
check('★ 不出现裸码行（HK/TW/SG/JP/KR 有城名；US/DE 这类认不出城市写国家名）',
  !s.regs.some((r) => /^[A-Z]{2}$/.test(r.text)) && s.regs.some((r) => r.text === 'United States') && s.regs.some((r) => r.text === 'Germany'),
  JSON.stringify(s.regs.map((r) => r.text)))
// ★ 2026-10-08：地区行上的离线可见性（这块面板以前对「离线」一个字都不说 —— 针的颜色
//   也不分在线离线）。有离线的行挂一枚小点 + 悬停写明台数；全在线的行不许有点。
{
  const hkRow = s.regs.find((r) => r.text === 'Hong Kong')
  check('★ 地区里有离线机器时行上看得到（HK 那行：小点 + 悬停「5 台 · 1 台离线」）',
    hkRow?.dot === true && (hkRow.title || '').indexOf('5 台') >= 0 && (hkRow.title || '').indexOf('1 台离线') >= 0,
    JSON.stringify(hkRow))
  const usRow = s.regs.find((r) => r.text === 'United States')
  check('★ 全在线的地区不带离线点（United States 那行）', usRow?.dot === false, JSON.stringify(usRow))
  check('「全部」那格悬停写明合计口径（27 台里有 2 台认不出国家、不上地区列表）',
    (s.zones[0]?.title || '').indexOf('27 台') >= 0 && (s.zones[0]?.title || '').indexOf('2 台') >= 0 && (s.zones[0]?.title || '').indexOf('认不出国家') >= 0,
    s.zones[0]?.title)
}
check('控制台无异常', errors.length === 0, errors.join(' | '))
await shot('03-synth-desktop.png')

console.log('\n=== 八、深色 / 亮色两套都要对 ===')
// ★ 必须**显式**跑两遍：headless Chrome 的默认是亮色，只切一次亮色等于拿亮色跟亮色比，
// 那两条断言会恒真（第一版就是这么写的，写的时候没看出来）。
const themed = async (theme) => {
  await js(`(() => { localStorage.setItem('theme', '${theme}'); return true })()`)
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` })
  await sleep(1400)
  return JSON.parse(await js(READ))
}
const dark = await themed('dark')
check('深色下照常渲染', dark.panel === true && dark.landPts > 200, JSON.stringify(dark.landPts))
check('深色下 land/ocean 用的是深色那一套（与亮色不同）', dark.landFill !== '', `${dark.landFill}`)
check('深色下针是深色那档的琥珀', dark.pinStroke === dark.warn, `${dark.pinStroke} vs ${dark.warn}`)
check('深色下控制台无异常', errors.length === 0, errors.join(' | '))
await shot('04a-synth-dark.png')
await shotSide('04c-synth-dark-region.png')
const light = await themed('light')
check('亮色下照常渲染', light.panel === true && light.landPts > 200, JSON.stringify(light.landPts))
check('★ 亮色下陆地是另一套染色（不是深色那套）', light.landFill !== dark.landFill, `${dark.landFill} → ${light.landFill}`)
check('★ 标签文字的灰度跟着主题走', light.labelFill !== dark.labelFill, `${dark.labelFill} → ${light.labelFill}`)
check('亮色下控制台无异常', errors.length === 0, errors.join(' | '))
await shot('04b-synth-light.png')

console.log('\n=== 九、手机视口 390×844 ===')
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] })
await js(`(() => { localStorage.removeItem('theme'); return true })()`)
await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` })
await sleep(1600)
const mobile = JSON.parse(await js(READ))
check('窄屏照常画地球（不是像上游那样整块不画）', mobile.panel === true && mobile.landPts > 50, `${mobile.landPts} 个点`)
// ★ 2026-10-07 站长看过手机上的 LOW 档后说「地球太简陋了」→ 窄屏不再降档，跟桌面同档：
//   detailed 岸线（不是 104 点的粗草图）、30° 经纬网、1 条扫掠、引线。
//   回退开关是 Globe.tsx 里的 NARROW_LOW_TIER（改回 true 即一行回退）；那条路径由这几条断言守着，
//   真要回退就得连着这里一起改 —— 免得"悄悄降档"没人发现。
check('★ 窄屏不再降档：与桌面同档（detailed 岸线 + 30° 网 + 1 扫掠 + 引线）',
  (mobile.caption || '').indexOf('· MEDIUM') > 0 && mobile.sweeps === 1 && mobile.links > 0 && mobile.landPts > 250,
  `${mobile.caption} / 岸线点 ${mobile.landPts}（LOW 档约 120）/ ${mobile.wires} 条网线 / ${mobile.sweeps} 扫掠 / ${mobile.links} 连线`)
check('★ 窄屏把竖向手势让给页面滚动（touch-action: pan-y）', mobile.atlas?.touch === 'pan-y', String(mobile.atlas?.touch))
check('窄屏面板是上下两段（单列）', String(mobile.cols).split(' ').length === 1, mobile.cols)
check('窄屏圆盘压到 210（省掉上下各 38px 的空档）', mobile.atlas?.h === 210, `${mobile.atlas?.h}`)
check('窄屏标签仍然不压地球', mobile.labelMinDist > 92, `${Math.round(mobile.labelMinDist)}`)
check('★ 窄屏上超长的那行标签也没被裁（靠画布留白撑开）', clipped(mobile).length === 0, JSON.stringify(clipped(mobile)))
check('★ 窄屏画布确实撑开了（桌面不需要、窄屏需要）', mobile.viewBox !== s.viewBox, `${s.viewBox} → ${mobile.viewBox}`)
check('★ 放不下的那行字被截成省略号（不是让视口裁掉）',
  mobile.labelText.some((t) => t.endsWith('…')), JSON.stringify(mobile.labelText.filter((t) => t.endsWith('…'))))
check('窄屏地球没有被挤小太多（撑开量封顶 36，圆盘至少还有 84% 大）', (() => {
  const pad = Number(String(mobile.viewBox).split(' ')[0])
  return pad <= -0.5 ? 460 / (460 - pad * 2) >= 0.84 : true
})(), mobile.viewBox)
check('窄屏没有横向溢出（页面不左右滚）', await js('document.documentElement.scrollWidth <= 390'), await js('String(document.documentElement.scrollWidth)'))
check('窄屏控制台无异常', errors.length === 0, errors.join(' | '))
await sleep(400)
await shot('05-synth-mobile.png')
await send('Emulation.clearDeviceMetricsOverride')

console.log('\n=== 十、六洲七格窄屏排布 & globeOn=false 不吃 URL 筛选 ===')
{
  // 六个洲各一台（原来的 7 台/26 台夹具最多只出现 3 个洲，压不出「七格」那一行）。
  fleet = [
    synth('示例 一中', 'CN', true, 1), synth('示例 二中', 'DE', true, 2), synth('示例 三中', 'ZA', true, 3),
    synth('示例 四中', 'US', true, 4), synth('示例 五中', 'BR', true, 5), synth('示例 六中', 'AU', true, 6),
  ]
  config = {}
  const openSix = async (width, height) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 3, mobile: true })
    await js(`window.__preSix = 1; true`)
    await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` })
    let st = null
    for (let i = 0; i < 40; i++) {
      await sleep(250)
      try {
        if (await js('window.__preSix === 1')) continue
        st = JSON.parse(await js(READ))
      } catch { continue }
      if (st && st.panel && st.zones.length === 7) break
    }
    return st
  }
  const zonesFit = async () => JSON.parse(await js(`(() => {
    const z = document.querySelector('.globe-zones');
    if (!z) return JSON.stringify({ missing: true });
    const cs = [...z.children];
    return JSON.stringify({
      count: cs.length,
      rows: new Set(cs.map((c) => Math.round(c.getBoundingClientRect().top))).size,
      sw: z.scrollWidth, cw: z.clientWidth,
      pageOverflow: document.documentElement.scrollWidth > window.innerWidth,
    });
  })()`))

  const six390 = await openSix(390, 844)
  check('390 宽：六个洲的七格洲筛选都在（按固定洲序）',
    !!six390 && JSON.stringify(six390.zones.map((z) => z.key)) === JSON.stringify(['all', 'asia', 'europe', 'africa', 'namerica', 'samerica', 'oceania']),
    JSON.stringify(six390?.zones.map((z) => [z.key, z.count])))
  const f390 = await zonesFit()
  check('390 宽：洲筛选条七格排成一行、不溢出（无横向滚动）',
    f390.count === 7 && f390.rows === 1 && f390.sw <= f390.cw && !f390.pageOverflow, JSON.stringify(f390))

  const six360 = await openSix(360, 800)
  const f360 = await zonesFit()
  check('360 宽：七格仍排成一行（≤374 的收紧档）、不横向溢出',
    !!six360 && six360.panel === true && f360.count === 7 && f360.rows === 1 && f360.sw <= f360.cw && !f360.pageOverflow, JSON.stringify(f360))

  // 选亚洲：6 台收窄到 1 台（六洲数据各一台）
  await js(`(() => { const b = [...document.querySelectorAll('.globe-zone')].find((x) => (x.textContent || '').trim() === '亚洲'); b && b.click(); return !!b })()`)
  await sleep(450)
  const oneAsia = JSON.parse(await js(READ))
  check('六洲各一台：点「亚洲」列表只剩 1 台', oneAsia.cards === 1, `${oneAsia.cards} 张卡片`)

  // ★ 洲筛选归一化要回写内存：切到没有亚洲机器的分组时 URL 丢了 continent，再切回来不能「复活」筛选。
  fleet = [
    { ...synth('示例 甲一', 'CN', true, 1), group: '甲' },
    { ...synth('示例 甲二', 'DE', true, 2), group: '甲' },
    { ...synth('示例 乙一', 'US', true, 3), group: '乙' },
  ]
  config = {}
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
  await js(`window.__preGroup = 1; true`)
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` })
  let gp = null
  for (let i = 0; i < 40; i++) {
    await sleep(250)
    try {
      if (await js('window.__preGroup === 1')) continue
      gp = JSON.parse(await js(READ))
    } catch { continue }
    if (gp && gp.panel && gp.cards === 3 && gp.zones.length === 4) break
  }
  const pickGroup = async (text) => js(`(() => {
    const b = [...document.querySelectorAll('[role="group"][aria-label="分组"] button')].find((x) => (x.textContent || '').includes(${JSON.stringify(text)}));
    if (!b) return false; b.click(); return true;
  })()`)
  check('（前置）分组标签「甲 / 乙」都在，初始 3 台', gp?.cards === 3 && (await pickGroup('甲')) === true, `${gp?.cards} 张`)
  await sleep(500)
  await js(`(() => { const b = [...document.querySelectorAll('.globe-zone')].find((x) => (x.textContent || '').trim() === '亚洲'); b && b.click(); return !!b })()`)
  await sleep(450)
  const gAsia = JSON.parse(await js(READ))
  check('（前置）甲组里选亚洲：2 台剩 1 台', gAsia.cards === 1 && gAsia.zones.find((z) => z.text === '亚洲')?.on === true, `${gAsia.cards} 张`)
  await pickGroup('乙')
  await sleep(550)
  const gBeta = JSON.parse(await js(READ))
  const gBetaSearch = decodeURIComponent(String(await js('location.search')))
  check('切到没有亚洲的乙组：洲筛选归一化成「全部」（只剩乙组 1 台，URL 不再带 continent）',
    gBeta.cards === 1 && gBeta.zones[0]?.on === true && !gBetaSearch.includes('continent='), JSON.stringify({ cards: gBeta.cards, search: gBetaSearch }))
  await pickGroup('甲')
  await sleep(550)
  const gBack = JSON.parse(await js(READ))
  const gBackSearch = decodeURIComponent(String(await js('location.search')))
  check('★ 再切回甲组：旧洲筛选不复活（2 台都在、「全部」选中、URL 不带 continent）',
    gBack.cards === 2 && gBack.zones[0]?.on === true && !gBackSearch.includes('continent='), JSON.stringify({ cards: gBack.cards, search: gBackSearch }))

  // 地区筛选的归一化回写同理：选 Germany → 切到没有 Germany 的乙组 → 切回甲组不能复活。
  const pickRegText = async (text) => js(`(() => {
    const b = [...document.querySelectorAll('.globe-rows button.globe-reg')].find((x) => (x.textContent || '').includes(${JSON.stringify(text)}));
    return b ? (b.click(), true) : false;
  })()`)
  check('（前置）甲组里有 Germany 地区行', await pickRegText('Germany'))
  await sleep(500)
  const rSel = JSON.parse(await js(READ))
  check('（前置）选 Germany：列表只剩 1 台', rSel.cards === 1 && rSel.regs.some((r) => r.on), JSON.stringify({ cards: rSel.cards, regs: rSel.regs.map((r) => [r.text, r.on]) }))
  await pickGroup('乙')
  await sleep(550)
  const rBeta = JSON.parse(await js(READ))
  const rBetaSearch = decodeURIComponent(String(await js('location.search')))
  check('切到没有 Germany 的乙组：地区筛选归一化清掉（1 台、无行按下、URL 不带 region）',
    rBeta.cards === 1 && rBeta.regs.every((r) => !r.on) && !rBetaSearch.includes('region='), JSON.stringify({ cards: rBeta.cards, search: rBetaSearch }))
  await pickGroup('甲')
  await sleep(550)
  const rBack = JSON.parse(await js(READ))
  const rBackSearch = decodeURIComponent(String(await js('location.search')))
  check('★ 再切回甲组：旧地区筛选不复活（2 台都在、无行按下、URL 不带 region）',
    rBack.cards === 2 && rBack.regs.every((r) => !r.on) && !rBackSearch.includes('region='), JSON.stringify({ cards: rBack.cards, search: rBackSearch }))

  // globeOn=false：URL 里的洲不该静默把列表筛剩 1 台（面板/开关/取消入口都不在页面上）。
  config = { globeOn: false }
  await send('Emulation.clearDeviceMetricsOverride')
  await js(`window.__preCfgOff = 1; true`)
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/?continent=asia` })
  let cfgOff = null
  for (let i = 0; i < 40; i++) {
    await sleep(250)
    try {
      if (await js('window.__preCfgOff === 1')) continue
      cfgOff = JSON.parse(await js(READ))
    } catch { continue }
    if (cfgOff && cfgOff.panel === false && cfgOff.cards === fleet.length) break
  }
  await sleep(450)
  const cfgSearch = String(await js('location.search'))
  check('globeOn=false：?continent=asia 不再静默筛列表（回到全部节点，开关也不出现）',
    cfgOff?.panel === false && cfgOff?.cards === fleet.length && cfgOff?.toggle === null,
    JSON.stringify({ panel: cfgOff?.panel, cards: cfgOff?.cards, toggle: cfgOff?.toggle, want: fleet.length }))
  check('globeOn=false：地址栏里的 continent 被归一化清掉', cfgSearch === '', JSON.stringify(cfgSearch))

  // region 这一半同样不能被 globeOn=false 的 URL 静默筛列表。
  await js(`window.__preRegion = 1; true`)
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/?region=DE` })
  let cfgOffReg = null
  for (let i = 0; i < 40; i++) {
    await sleep(250)
    try {
      if (await js('window.__preRegion === 1')) continue
      cfgOffReg = JSON.parse(await js(READ))
    } catch { continue }
    if (cfgOffReg && cfgOffReg.panel === false && cfgOffReg.cards === fleet.length) break
  }
  await sleep(450)
  const regSearch = String(await js('location.search'))
  check('globeOn=false：?region=DE 不再静默筛列表（全部节点照常显示、开关不出现）',
    cfgOffReg?.panel === false && cfgOffReg?.cards === fleet.length && cfgOffReg?.toggle === null,
    JSON.stringify({ panel: cfgOffReg?.panel, cards: cfgOffReg?.cards, toggle: cfgOffReg?.toggle, want: fleet.length }))
  check('globeOn=false：地址栏里的 region 被归一化清掉', regSearch === '', JSON.stringify(regSearch))
  config = {}
}

console.log(`\n${fail ? '✗' : '✓'} globe: ${pass} 条通过 / ${fail} 条失败（截图在 ${OUT}/）`)
chrome?.kill()
server.close()
process.exit(fail ? 1 : 0)
