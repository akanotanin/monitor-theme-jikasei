#!/usr/bin/env node
// 更新说明（GitHub Release body + 仓库内 markdown）的体例校验（本地手工工具）。
//
// 用法：
//   node tools/check_release_notes.mjs <file.md> [...]
//   node tools/check_release_notes.mjs --release akanotanin/monitor-theme-jikasei@1.41.0
//
// 体例（自包含口径，不依赖外部文档）：
//   ① 小节只许用 新增 / 改进 / 修复 / 其它，顺序固定，空节不写
//   ② 条目 `- **短语**：说明。`（全角冒号、句号收尾），短语 ≤ 16 字（含 `标识符` 放宽到 26）
//   ③ 单条 ≤ 60 字（不含 markdown 标记），根因留给 commit message
//   ④ 小节用 `###`，不用 `##`
//   ⑤ 末尾一条 `**Full Changelog**: <compare 链接>`
//   ⑥ 不许出现站点规模 / 私有域名 / 部署状态（脱敏）
//   ⑦ 不用表格、不嵌代码块、不写「升级 / 安装」小节
//
// 退出码：0 全过；1 有违规；2 用法错误。
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const SECTIONS = ['新增', '改进', '修复', '其它']
const MAX_ITEM = 60
const MAX_PHRASE = 16        // 纯中文短语
const MAX_PHRASE_CODE = 26   // 短语里带 `标识符` 时放宽（历史 p90=16，最长 41）
// 只放通用的「部署状态」词：具体站点规模、私有域名与主机名由使用者在本地补充
// （`RELEASE_NOTES_EXTRA_PRIVATE` 用 `|` 分隔自定义词），不写进公开仓库。
const PRIVATE = new RegExp(
  ['线上', '现网', '本站', ...(process.env.RELEASE_NOTES_EXTRA_PRIVATE ?? '').split('|').filter(Boolean)].join('|'),
  'g',
)

/** markdown 标记不算长度：`code`、**粗体**、链接与裸 URL 都按可见字计 */
export function visibleLength(s) {
  return s
    .replace(/`[^`]*`/g, (m) => m.slice(1, -1))
    .replace(/\*\*/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\s+/g, '')
    .length
}

export function check(text, name = 'notes') {
  const body = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const problems = []
  const lines = body.split('\n')

  if (/\r/.test(text)) problems.push('含 CR（应为纯 LF）')

  // ④ 标题级别
  for (const l of lines) {
    if (/^## [^#]/.test(l)) problems.push(`用了 \`##\`：${l.trim()}`)
  }

  // ① 小节
  const heads = [...body.matchAll(/^### (.+)$/gm)].map((m) => m[1].trim())
  for (const h of heads) {
    if (!SECTIONS.includes(h)) problems.push(`小节名不在词表内：「${h}」（只许 ${SECTIONS.join(' / ')}）`)
    if (h === '升级' || h === '安装') problems.push(`不写「${h}」小节，并进「其它」一句`)
  }
  const idx = heads.map((h) => SECTIONS.indexOf(h))
  for (let i = 1; i < idx.length; i++) {
    if (idx[i] < idx[i - 1]) problems.push(`小节顺序错：${heads[i - 1]} 在 ${heads[i]} 之前`)
  }
  for (const h of new Set(heads)) {
    if (heads.filter((x) => x === h).length > 1) problems.push(`小节「${h}」重复出现`)
  }
  if (heads.length === 0) problems.push('没有任何 `###` 小节')

  // ② ③ 条目
  const items = lines.filter((l) => l.startsWith('- '))
  if (items.length === 0) problems.push('没有任何条目')
  for (const l of items) {
    const len = visibleLength(l.slice(2))
    if (len > MAX_ITEM) problems.push(`条目 ${len} 字（上限 ${MAX_ITEM}）：${l.slice(0, 40)}…`)
    // 允许两种起句：`- **短语**：说明`（首选）与 `- 短语：说明`（历史里有「顺带：…」这类）。
    // 共同点是必须有全角冒号，且冒号前不许是整句（≤ 上面那档字数）。
    const bold = /^- \*\*(.+?)\*\*(：|$)/.exec(l)
    if (bold) {
      if (bold[2] !== '：') problems.push(`短语后面要用全角「：」：${l.slice(0, 40)}…`)
      const cap = bold[1].includes('`') ? MAX_PHRASE_CODE : MAX_PHRASE
      const n = visibleLength(bold[1])
      if (n > cap) problems.push(`短语 ${n} 字（上限 ${cap}）：${bold[1]}`)
    } else {
      const plain = /^- ([^：]{1,20})：/.exec(l)
      if (!plain) problems.push(`条目要有「短语：」起句（加粗更佳）：${l.slice(0, 40)}…`)
      else if (visibleLength(plain[1]) > MAX_PHRASE) {
        problems.push(`短语 ${visibleLength(plain[1])} 字（上限 ${MAX_PHRASE}）：${plain[1]}`)
      }
    }
    if (!/[。）」`]$/.test(l.trim())) problems.push(`条目没以句号收尾：${l.slice(-20)}`)
  }

  // ⑦ 形态
  if (/^\|/m.test(body)) problems.push('不用表格')
  if (body.includes('```')) problems.push('不嵌代码块')

  // ⑤ Changelog 链接
  const cl = /^\*\*Full Changelog\*\*: (\S+)$/m.exec(body)
  if (!cl) problems.push('缺 `**Full Changelog**: <链接>` 一行')
  else {
    if (!/^https:\/\/github\.com\/[^/]+\/[^/]+\/compare\/[^.]+\.[^.]+\.[^.]+\.\.\.[^.]+\.[^.]+\.[^.]+$/.test(cl[1])) {
      problems.push(`Changelog 链接不是 compare/x.y.z...x.y.z 形态：${cl[1]}`)
    }
    const tail = body.slice(body.indexOf(cl[0]) + cl[0].length).trim()
    if (tail) problems.push('Full Changelog 之后不该还有内容')
  }

  // ⑥ 脱敏
  const hits = [...body.matchAll(PRIVATE)].map((m) => m[0])
  if (hits.length) problems.push(`出现私有信息：${[...new Set(hits)].join(', ')}`)

  return { name, problems, items: items.length, sections: heads }
}

function fromRelease(ref) {
  // ref = owner/repo@tag
  const [repo, tag] = ref.split('@')
  if (!repo || !tag) throw new Error('--release 需要 owner/repo@tag')
  return execFileSync('gh', ['release', 'view', tag, '-R', repo, '--json', 'body', '-q', '.body'], {
    encoding: 'utf8',
    env: process.env,
  })
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` ||
    process.argv[1]?.endsWith('check_release_notes.mjs')) {
  const args = process.argv.slice(2)
  if (args.length === 0) {
    console.error('用法：node tools/check_release_notes.mjs <file.md> [...] | --release owner/repo@tag')
    process.exit(2)
  }
  const targets = []
  if (args[0] === '--release') {
    for (const ref of args.slice(1)) targets.push([`${ref}`, fromRelease(ref)])
  } else {
    for (const f of args) targets.push([f, readFileSync(f, 'utf8')])
  }
  let fail = 0
  for (const [name, text] of targets) {
    const r = check(text, name)
    if (r.problems.length === 0) {
      console.log(`PASS  ${name}  （${r.sections.join(' / ')}，${r.items} 条）`)
    } else {
      fail++
      console.log(`FAIL  ${name}  （${r.sections.join(' / ') || '无小节'}，${r.items} 条）`)
      for (const p of r.problems) console.log(`      · ${p}`)
    }
  }
  console.log(`\n${targets.length - fail} PASS / ${fail} FAIL`)
  process.exit(fail ? 1 : 0)
}
