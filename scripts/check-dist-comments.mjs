// 发布产物门禁：dist 是访客能直接 View Source 的公开面，不许带解释性注释。
// build 里的 stripShippedComments 负责剥；这里负责“它万一失效就打包失败”。
import { existsSync, readFileSync } from "node:fs"

const bad = []
const html = "dist/index.html"
if (!existsSync(html)) {
  bad.push(`${html} 不存在（先跑 npm run build）`)
} else {
  const s = readFileSync(html, "utf8")
  const n = (s.match(/<!--/g) || []).length
  if (n) bad.push(`${html} 里还有 ${n} 段 HTML 注释`)
}
const probe = "dist/title-probe.js"
if (existsSync(probe)) {
  const s = readFileSync(probe, "utf8")
  const lineComments = s.split(/\r?\n/).filter((l) => /^\s*\/\//.test(l)).length
  const blockComments = (s.match(/\/\*/g) || []).length
  if (lineComments + blockComments) bad.push(`${probe} 里还有 ${lineComments + blockComments} 处注释`)
}
if (bad.length) {
  console.error("✗ 发布产物含有开发期注释：\n  " + bad.join("\n  "))
  process.exit(1)
}
console.log("✓ 发布产物无开发期注释")
