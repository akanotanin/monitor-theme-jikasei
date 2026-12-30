// 延迟图的调色板护栏（2026-12-30 补）：
// 多线路延迟图的每条线路按 NodeDetail 的 COLORS 表取 var(--chart-N)。这套 token 只在 index.css
// 里定义、由主题自己消费 —— 少定义一档，那条线的 stroke / 图例色条 / tooltip 圆点会一起变成
// 「没有颜色」：页面不报错、控制台也干净，只有图上少了两枚色点（缺 --chart-6 / --chart-7 时
// 第 6、7 条线路就是这样）。
//
// 所以这里做静态对账：源码里的色档表 ↔ 构建产物 CSS 里每一档在**亮色 :root 与暗色 .dark
// 两个作用域**各有一份定义。只看「整份 CSS 里出现次数 ≥2」会被同作用域重复声明骗过。
// 独立运行（不启浏览器）：`node tools/verify_chart_palette.mjs`；先 `npm run build`。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

let pass = 0, fail = 0
const check = (what, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${detail ? ' — ' + detail : ''}`)
  if (ok) pass++; else fail++
}
const readText = (file) => {
  if (!existsSync(file)) return null
  try { return readFileSync(file, 'utf8') } catch { return null }
}

// 1. 源码里的色档表：`const COLORS = [1, 2, …9].map((n) => \`var(--chart-${n})\`)`
const SRC_TSX = 'src/components/NodeDetail.tsx'
const SRC_CSS = 'src/index.css'
const src = readText(SRC_TSX)
check(`读得到 ${SRC_TSX}`, src !== null)
const srcCss = readText(SRC_CSS)
check(`读得到 ${SRC_CSS}（freshness 检查要用它）`, srcCss !== null)
const line = src ? src.split('\n').find((l) => l.includes('const COLORS = [')) : null
const listText = line ? (line.match(/\[([0-9,\s]+)\]/) || [])[1] : undefined
const palette = listText ? listText.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n)) : []
check('NodeDetail 里找得到延迟图色档表（COLORS）', palette.length > 0, JSON.stringify(palette))
check('色档表从 1 开始连续（缺号会让某档白白空着）', palette.length > 0 && palette.every((n, i) => n === i + 1), JSON.stringify(palette))

// 2. 构建产物里那份 CSS（index.html 引用的那一份，不是随便什么 .css）
const INDEX = 'dist/index.html'
const html = readText(INDEX)
const href = html ? (html.match(/href="([^"]+\.css)"/) || [])[1] : null
const targetCss = href ? join('dist', href.replace(/^\//, '')) : null
const targetOk = !!targetCss && existsSync(targetCss)
// ★ index.html 缺失或 href 指不到 CSS 时不能拿 assets 里的兜底 CSS 冒充「指着」：拆成两条 check。
check('dist/index.html 存在且引用了构建出的 CSS 文件', html !== null && targetOk, String(targetCss || href || INDEX))
let cssFile = targetOk ? targetCss : null
if (!cssFile) {
  // 兜底：assets 里唯一那份 css（只为把后面的色档审计跑完，但上面已有一条 FAIL）
  const any = existsSync('dist/assets') ? readdirSync('dist/assets').filter((f) => f.endsWith('.css')) : []
  if (any.length === 1) cssFile = join('dist/assets', any[0])
}
const css = cssFile ? readText(cssFile) : null
check('读得到构建 CSS 文本', css !== null, String(cssFile || '（没有可用的 CSS）'))

// 2b. 构建产物不能比源码旧（否则对着旧 CSS 假绿）。dist 缺失时上面已报，不重复刷屏。
if (css !== null && src !== null && srcCss !== null && existsSync(INDEX)) {
  const builtAt = statSync(INDEX).mtimeMs
  const newer = [SRC_CSS, SRC_TSX].filter((f) => existsSync(f) && statSync(f).mtimeMs > builtAt)
  check('dist 是由当前源码构建的（不是旧产物；改完先 npm run build）', newer.length === 0,
    newer.length ? `比 dist 新：${newer.join('、')}` : '')
}

// 3. 按作用域解析：亮色 :root 块 与 暗色 .dark 块各收一份变量表。
//    （Tailwind 构建出来的 :root{--chart-1:…} 与 .dark{--chart-1:…} 都是简单顶层块。）
function scopeVars(text) {
  const light = new Set(), dark = new Set()
  for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1].trim()
    const isDark = /(^|,)\s*\.dark\s*(,|$)/.test(sel)
    const isLight = /(^|,)\s*:root\b/.test(sel)
    if (!isDark && !isLight) continue
    for (const n of m[2].matchAll(/--chart-(\d+)\s*:/g)) (isDark ? dark : light).add(Number(n[1]))
  }
  return { light, dark }
}
function missingByScope(text, list) {
  const { light, dark } = scopeVars(text)
  return {
    light: list.filter((n) => !light.has(n)),
    dark: list.filter((n) => !dark.has(n)),
  }
}

// 3a. 审计函数自检（合成 CSS 一跑就知道它真的会红）：
//     · 暗色缺 --chart-1 → 必须报在 dark 里（旧实现只看全文出现次数会假绿）
//     · 同一作用域重复写两次 --chart-2 → 不算数（light/dark 分开收集，不会被次数骗过）
{
  const fake = ':root{--chart-1:a;--chart-2:b;--chart-2:b2}.dark{--chart-2:b}.x{--chart-1:a}'
  const m = missingByScope(fake, [1, 2])
  check('自检：暗色缺 --chart-1 会被抓出来（同作用域重复声明凑数也不算）',
    JSON.stringify(m.light) === '[]' && JSON.stringify(m.dark) === '[1]', JSON.stringify(m))
}

if (css !== null && palette.length) {
  const missing = missingByScope(css, palette)
  check('每一档在亮色 :root 里都定义了 --chart-N',
    missing.light.length === 0, missing.light.length ? `缺：${missing.light.map((n) => `--chart-${n}`).join('、')}` : `全部 ${palette.length} 档`)
  check('每一档在暗色 .dark 里都定义了 --chart-N（只写一份另一种主题下就没颜色）',
    missing.dark.length === 0, missing.dark.length ? `缺：${missing.dark.map((n) => `--chart-${n}`).join('、')}` : `全部 ${palette.length} 档`)
  const bad = [...new Set([...missing.light, ...missing.dark])].sort((a, b) => a - b)
  if (bad.length) {
    // 指明是哪几条线路会缺色，读的人不用回去翻代码
    console.log(`  INFO  受影响线路：${bad.map((n) => `延迟图第 ${n} 条（--chart-${n}）`).join('、')} 的 stroke / 图例色条 / tooltip 圆点会没有颜色`)
  }
} else {
  check('能从构建 CSS 里审计出每档亮/暗定义', false, '缺 dist 或色档表，先 npm run build')
}

console.log(`\n${pass} PASS / ${fail} FAIL`)
process.exit(fail ? 1 : 0)
