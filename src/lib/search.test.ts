// 搜索口径：名称 / 地区 / 系统三处命中即算中；多个关键词是「都要中」（AND）。
// 跑法同另外几个：`npm test`（Node 自己剥类型，不需要 runner）。
// 没有任何东西 import 它，所以不进 bundle。
import { searchNodes, searchText, searchTerms, highlightRanges } from "./search.ts"
import type { Node } from "./api.ts"

let failed = 0
function eq(got: unknown, want: unknown, what: string) {
  const [a, b] = [JSON.stringify(got), JSON.stringify(want)]
  if (a !== b) {
    failed++
    console.error(`✗ ${what}\n    得到 ${a}\n    期望 ${b}`)
  }
}

function node(id: number, name: string, over: Partial<Node> = {}): Node {
  return {
    id, name, sort: id, public: true, online: true, country: "", group: "",
    last_seen: 0, metrics: null, os: "", kernel: "", arch: "", virt: "", cpu_name: "",
    cpu_cores: 0, mem_total: 0, swap_total: 0, disk_total: 0, agent_version: "",
    price: 0, currency: "", billing_cycle: "", expires_at: null, traffic_limit: 0,
    traffic_mode: "sum", traffic_reset_day: 1, total_rx: 0, total_tx: 0,
    month_rx: 0, month_tx: 0, month_start: "", day_rx: 0, day_tx: 0,
    ...over,
  }
}

// 六台，三处字段各不重样：
//   ①东京 ②东京（Ubuntu） ③香港（Ubuntu） ④法兰克福（Debian） ⑤新加坡（Alpine，名字里没有中文） ⑥美国（Windows，没有分组）
const nodes = [
  node(1, "东京一号", { group: "东京", country: "JP", os: "Debian GNU/Linux 12 (bookworm)" }),
  node(2, "东京二号", { group: "东京", country: "JP", os: "Ubuntu 22.04.4 LTS" }),
  node(3, "香港一号", { group: "香港", country: "HK", os: "Ubuntu 22.04.4 LTS" }),
  node(4, "法兰克福一号", { group: "法兰克福", country: "DE", os: "Debian GNU/Linux 12 (bookworm)" }),
  node(5, "SG-Edge", { group: "新加坡", country: "SG", os: "Alpine Linux 3.20" }),
  node(6, "US-Backup", { group: "", country: "US", os: "Windows Server 2022" }),
]
const ids = (query: string) => searchNodes(nodes, query).shown.map((n) => n.id)

// 没在搜：原样返回，连数组都不重建（同一份引用，React 才不会白重算）。
const idle = searchNodes(nodes, "")
eq([idle.active, idle.hit, idle.total, idle.shown === nodes], [false, 6, 6, true], "空词＝没在搜，原样返回")
eq(searchNodes(nodes, "   ").active, false, "只有空白也算没在搜")
eq(searchNodes(nodes, "\u3000").active, false, "全角空格也算空白")

// 名称。
eq(ids("东京一号"), [1], "按名称搜")
eq(ids("edge"), [5], "名称大小写不敏感")

// 地区：分组、中文城市名、城市英文名、国家码、中文国名，五条路都要通。
eq(ids("东京"), [1, 2], "分组/名称里的中文城市名")
eq(ids("tokyo"), [1, 2], "城市英文名（地区列表里显示的那个）")
eq(ids("HK"), [3], "国家码")
eq(ids("hk"), [3], "国家码小写")
eq(ids("日本"), [1, 2], "中文国名（美国/日本这类 alias 只给搜索用）")
eq(ids("美国"), [6], "中文国名对没有分组的机器也成立")
eq(ids("新加坡"), [5], "分组名里的中文城市名（名称里没有）")

// 系统。
eq(ids("debian"), [1, 4], "按系统搜")
eq(ids("DEBIAN"), [1, 4], "系统大小写不敏感")
eq(ids("ubuntu 22"), [2, 3], "系统里带空格的两个词也要能中")
eq(ids("windows"), [6], "系统带墙的那台也搜得到")

// 多词 AND：命中一路收窄。
eq(ids("东京 ubuntu"), [2], "两个词都要中（AND）")
eq(ids("东京 debian"), [1], "地区 + 系统叠起来")
eq(ids("东京 香港"), [], "两个地区并列＝没有一台同时是两地")

// 搜不到的：命中 0，但 total 还是原样的台数（空态文案要说得出「几台里一台都没中」）。
const miss = searchNodes(nodes, "zzz")
eq([miss.hit, miss.total, miss.active, miss.terms], [0, 6, true, ["zzz"]], "搜不到时命中 0、总数不变")
eq(miss.shown, [], "搜不到时列表为空")

// 搜到但被别的字段挡住：价格/备注这些不在搜索口径里。
const priced = [node(7, "备用机", { group: "东京", country: "JP", os: "Debian 12", price: 349, remark: "深港专线" })]
eq(searchNodes(priced, "349").hit, 0, "价格不参与搜索")
eq(searchNodes(priced, "深港专线").hit, 0, "默认不收备注")
eq(searchNodes(priced, "东京").hit, 1, "同一台按分组仍然搜得到")

// ── 备注（显式开关，2026-12-24）：只有当前卡片形态会把备注摊在卡面时，App 才传 remarks ──
//   · 私有备注（remark）与公开备注（public_remark）都按 remarkChips 拆成枚；
//   · 不开开关时与从前逐字一致（上面的「默认不收备注」）；开了之后逗号分隔的每一枚都能搜。
const tagged = [
  node(31, "JP-TYO-01", { group: "", country: "JP", os: "Debian 12", remark: "备用机, 深港专线", public_remark: "年付，低配测试" }),
  node(32, "SG-02", { group: "", country: "SG", os: "Debian 12", public_remark: "仅自用" }),
]
const tids = (q: string) => searchNodes(tagged, q, { remarks: true }).shown.map((n) => n.id)
// 宽卡底注最多只画前 3 枚：搜索也只收看得见的那几枚（第 4 枚起不命中，免得搜到却看不到）。
const tids3 = (q: string) => searchNodes(tagged, q, { remarks: true, remarkLimit: 3 }).shown.map((n) => n.id)
eq(searchNodes(tagged, "备用机").hit, 0, "默认不收私有备注")
eq(tids("备用机"), [31], "开启后备注族里的私有枚可搜")
eq(tids("深港"), [31], "私有备注里的子串可搜")
eq(tids("低配测试"), [31], "全角逗号分隔的公开备注可搜")
eq(tids("仅自用"), [32], "公开备注可搜")
eq(tids("东京"), [31], "开了备注也照旧按地区搜")
eq(tids("东京 备用机"), [31], "地区 + 备注两个词 AND")
// 夹具 31 的备注顺序（私有在前、公有在后）：备用机 / 深港专线 / 年付 / 低配测试
eq(tids("低配测试"), [31], "不设上限时第 4 枚备注也能搜到")
eq(tids3("年付"), [31], "上限 3 枚：第 3 枚仍能搜到")
eq(tids3("低配测试"), [], "上限 3 枚：第 4 枚备注不命中（卡面看不见它）")
eq(searchText(tagged[0], { remarks: true }).includes("深港专线"), true, "searchText 开启时收备注文本")
eq(searchText(tagged[0]).includes("深港专线"), false, "searchText 默认不收备注文本")

// searchText 的组成部分逐项钉住（多了字段会被这条看见）。
const one = node(8, "机A", { group: "东京", country: "JP", os: "Debian 12" })
const text = searchText(one)
eq(["机a", "东京", "debian 12", "jp", "日本", "tokyo"].every((piece) => text.includes(piece)), true, "可搜文本含：名称/分组/系统/国家码/中文国名/城市英文名")
eq(searchTerms("  东京 \u3000debian  "), ["东京", "debian"], "拆词：全角空格、前后空白都吃掉")

// ── 同义替换（这一版的重点）：中文 ↔ 英文 ↔ 三字码/国家码，两个方向都要通 ──
eq(ids("東京"), [1, 2], "城市中文名（繁体，地球那张表里收了）")
eq(ids("TYO"), [1, 2], "城市三字码（东京）")
eq(ids("japan"), [1, 2], "英文国名 → 国家码 JP 的那两台")
eq(ids("JPN"), [1, 2], "英文国名缩写")
eq(ids("germany"), [4], "英文国名（德国）")
eq(ids("frankfurt"), [4], "城市英文名（地区列表里显示的那个）")
eq(ids("FRA"), [4], "城市三字码（法兰克福）")
eq(ids("法兰克福"), [4], "中文城市名（名称里就有）")
eq(ids("sg"), [5], "国家码小写（新加坡，同时又是城市三字码）")
// 整串名称不该被城市同义词扩散：东京那条正则不锚定的话，搜「东京一号」会把整个东京都捞出来。
eq(ids("东京一号"), [1], "整串名称不被城市同义词扩散（正则要锚定）")
// 洲：地球那张城市表认不出洲，靠洲→国家码那张表。
eq(ids("北美"), [6], "洲名（美国那台，没有分组）")
eq(ids("north america"), [6], "洲名的英文写法（带空格，拆词时要护着）")
eq(ids("asia"), [1, 2, 3, 5], "洲名英文（亚洲：日/港/新）")
eq(ids("大洋洲"), [], "洲名（大洋洲：本夹具里没有）")

// 洲/大区的边界夹具：**没有分组**、只靠国家码落位的机器。
const area = [
  node(11, "伦敦一号", { group: "", country: "GB", os: "Debian 12" }),
  node(12, "法兰克福一号", { group: "", country: "DE", os: "Ubuntu 22.04" }),
  node(13, "东京三号", { group: "", country: "JP", os: "Debian 12" }),
  node(14, "西雅图一号", { group: "美西", country: "US", os: "Debian 12" }),
]
const aids = (query: string) => searchNodes(area, query).shown.map((n) => n.id)
eq(aids("欧洲"), [11, 12], "洲名（中文）：英德那两台，哪怕没写分组")
eq(aids("europe"), [11, 12], "洲名英文")
eq(aids("EU"), [11, 12], "洲名缩写（大小写不敏感）")
eq(aids("欧洲 debian"), [11], "洲名与系统叠起来（AND）")
eq(aids("亚洲"), [13], "洲名（亚洲）")
eq(aids("美西"), [14], "分区名原样（按分组名匹配）")
eq(aids("west us"), [14], "分区名的英文写法（整串不拆）")
eq(aids("美东"), [], "分区名（美东：本夹具里没有）")
// ★短码按词边界：同族词里的国家码 de 不许因为子串命中跑 Debian 的机器。
eq(searchNodes([node(15, "美东一号", { group: "", country: "US", os: "Debian 12" })], "德国").hit, 0, "「德国」族里的短码 de 不许命中 Debian（短码按词边界）")
eq(searchNodes([node(15, "法兰克福一号", { group: "", country: "DE", os: "Debian 12" })], "德国").hit, 1, "真·德国机器搜「德国」照常命中")
// ★ 二字国家码只认 node.country，不能做整段文本词边界匹配（普通英文词/缩写会撞码）。
{
  const fp = [
    node(26, "Backup in Tokyo", { group: "", country: "JP", os: "Debian 12" }),
    node(27, "No.1 Box", { group: "", country: "DE", os: "Debian 12" }),
    node(28, "IT-Support", { group: "", country: "DE", os: "Debian 12" }),
    node(29, "my server", { group: "", country: "DE", os: "Debian 12" }),
    node(30, "Rio de Janeiro", { group: "", country: "BR", os: "Debian 12" }),
  ]
  eq(searchNodes(fp, "印度").shown.map((n) => n.id), [], "搜「印度」（in）不中名字里的普通词 in")
  eq(searchNodes(fp, "挪威").shown.map((n) => n.id), [], "搜「挪威」（no）不中 No.1 Box")
  eq(searchNodes(fp, "意大利").shown.map((n) => n.id), [], "搜「意大利」（it）不中 IT-Support")
  eq(searchNodes(fp, "马来西亚").shown.map((n) => n.id), [], "搜「马来西亚」（my）不中 my server")
  eq(searchNodes(fp, "德国").shown.map((n) => n.id), [27, 28, 29], "搜「德国」只中 country=DE 的三台，不中 Rio de Janeiro")
  eq(searchNodes(fp, "日本").shown.map((n) => n.id), [26], "搜「日本」只中 country=JP 的那台")
}
// 美国族不能扩散到全美洲（旧族里的裸 america 是 north/south/latin america 的子串）。
{
  const amer = [
    node(19, "美国机", { group: "", country: "US", os: "Debian 12" }),
    node(20, "巴西机", { group: "", country: "BR", os: "Debian 12" }),
    node(21, "智利机", { group: "", country: "CL", os: "Debian 12" }),
  ]
  eq(searchNodes(amer, "美国").shown.map((n) => n.id), [19], "搜「美国」只中美国，不中巴西/智利")
  eq(searchNodes(amer, "usa").shown.map((n) => n.id), [19], "搜「usa」只中美国")
}
// 中东大区覆盖表内的西亚国家（不只是 AE/IL/TR）。
eq(searchNodes([node(22, "利雅得机", { group: "", country: "SA", os: "Debian 12" })], "中东").shown.map((n) => n.id), [22], "SA 搜「中东」也中")
// 六个洲的显示名/英文都能搜到对应洲的国家（防止 CONTINENT_LABEL 某档在 WORD_FAMILIES 里没族）。
{
  const six = [
    node(31, "机一", { group: "", country: "JP", os: "Debian 12" }), node(32, "机二", { group: "", country: "DE", os: "Debian 12" }),
    node(33, "机三", { group: "", country: "ZA", os: "Debian 12" }), node(34, "机四", { group: "", country: "US", os: "Debian 12" }),
    node(35, "机五", { group: "", country: "BR", os: "Debian 12" }), node(36, "机六", { group: "", country: "AU", os: "Debian 12" }),
  ]
  for (const [q, id] of [["亚洲", 31], ["asia", 31], ["欧洲", 32], ["europe", 32], ["非洲", 33], ["africa", 33], ["北美", 34], ["north america", 34], ["南美", 35], ["south america", 35], ["大洋洲", 36], ["oceania", 36]] as const) {
    eq(searchNodes(six, q).shown.map((n) => n.id), [id], `洲名搜索（${q}）命中该洲那台`)
  }
}
// 洲搜索与地球洲筛选共用 COUNTRY_CONTINENT：TR 在地球归欧洲、PA 归北美，搜索也必须是同一口径。
const cross = [
  node(16, "伊斯坦布尔一号", { group: "", country: "TR", os: "Debian 12" }),
  node(17, "巴拿马一号", { group: "", country: "PA", os: "Debian 12" }),
]
eq(searchNodes(cross, "欧洲").shown.map((n) => n.id), [16], "TR 按洲表归欧洲（与地球洲筛选同一口径）")
eq(searchNodes(cross, "中东").shown.map((n) => n.id), [16], "TR 同时保留大区归类：搜「中东」仍中")
eq(searchNodes(cross, "北美").shown.map((n) => n.id), [17], "PA 按洲表归北美（中美洲并入北美）")
{
  // 表外国家码（XA）+ 城市线索（Tokyo）：地球洲筛选按 continentOf 兜成亚洲，搜索也必须中。
  const xa = [node(18, "Demo Tokyo", { group: "", country: "XA", os: "Debian 12" })]
  eq(searchNodes(xa, "亚洲").shown.map((n) => n.id), [18], "表外码 + 城市线索：搜「亚洲」命中（与洲筛选同一口径）")
  eq(searchNodes(xa, "asia").shown.map((n) => n.id), [18], "表外码 + 城市线索：搜「asia」也命中")
}

// ── 英文名字的机器：名称与分组里都没有中文，靠地球那张表把城市中文写法摊进可搜文本 ──
//    （用户报过「搜东不出东京、搜圣不出圣何塞」—— 站长用英文起名时就是这个情况。）
const en = [
  node(21, "JP-TYO-01", { group: "", country: "JP", os: "Debian 12" }),
  node(22, "US-SJC-01", { group: "", country: "US", os: "Debian 12" }),
  node(23, "ZZ-01", { group: "", country: "ZZ", os: "Debian 12" }),
]
const eids = (query: string) => searchNodes(en, query).shown.map((n) => n.id)
eq(eids("东"), [21], "英文名：中文部分字也中（东 → 东京）")
eq(eids("京"), [21], "英文名：京 → 东京")
eq(eids("东京"), [21], "英文名：中文全名也中")
eq(eids("東京"), [21], "英文名：繁体也中")
eq(eids("tokyo"), [21], "英文名：英文城市名也中")
eq(eids("TYO"), [21], "英文名：三字码也中")
eq(eids("圣"), [22], "英文名：圣 → 圣何塞")
eq(eids("塞"), [22], "英文名：塞 → 圣何塞")
eq(eids("圣何塞"), [22], "英文名：中文全名也中")
eq(eids("SJC"), [22], "英文名：三字码（圣何塞）")
eq(eids("san jose"), [22], "英文名：英文城市名带空格也中")
eq(searchNodes([en[2]], "东").hit, 0, "认不出城市的机器：搜中文城市名不中（不硬猜）")
// ── 前缀扩散：关键词是别名的前缀也算（`ty` → TYO → 东京）；反过来不算（见上面「东京一号」那条） ──
// ★ 旧夹具名字里就带着 TYO/SJC 码，'ty'/'sj' 被第一枚「原样子串」匹配器命中，`isCityPrefix` 分支
//   真空通过（2026-12-30 二审）。这里换成名字不带三字码的夹具，真正走到前缀分支。
{
  const pref = [
    node(24, "Tokyo 01", { group: "", country: "JP", os: "Debian 12" }),
    node(25, "San Jose 01", { group: "", country: "US", os: "Debian 12" }),
  ]
  const pids = (query: string) => searchNodes(pref, query).shown.map((n) => n.id)
  eq(pids("ty"), [24], "三字码前缀（ty → TYO → 东京）")
  eq(pids("TY"), [24], "三字码前缀（大写）")
  eq(pids("sj"), [25], "三字码前缀（sj → SJC → 圣何塞）")
  eq(searchNodes([en[2]], "ty").hit, 0, "认不出城市的机器：三字码前缀也不中")
}
// 一个拉丁字母（`t`）不当前缀用 —— 但这条**测不出来**：城市的英文名本来就在可搜文本里，
// 一个字母总会被「原样子串」那枚命中（这里是 2 台）。规则留着是为了别把 `t` 扩成一串城市，
// 说明写在 `isCityPrefix` 的注释里，不假装有断言罩着它。
eq(searchText(en[0]).includes("东京") && searchText(en[0]).includes("東京"), true, "可搜文本含城市的中文写法（含繁体）")

/* 命中区间的计算（卡片名字里描色用，见 components/TextHighlight）：只认**字面**出现、
   大小写不敏感；同词多处各成段、相邻与重叠都合并；空词忽略；没有命中返回空。 */
eq(highlightRanges("东京一号", ["东京"]), [[0, 2]], "字面命中的区间（含起止下标）")
eq(highlightRanges("SG-Edge", ["edge"]), [[3, 7]], "大小写不敏感（词小写、文本混合大小写）")
eq(highlightRanges("东京X东京", ["东京"]), [[0, 2], [3, 5]], "同词多处出现、隔开的各自成段")
eq(highlightRanges("东京一号", ["一号", "东京"]), [[0, 4]], "相邻/乱序的命中合并成一段")
eq(highlightRanges("abc", ["bc", "ab"]), [[0, 3]], "重叠的命中合并成一段")
eq(highlightRanges("东京一号", ["上海"]), [], "没有字面命中就没有区间")
eq(highlightRanges("东京一号", ["", "  "]), [], "空词与纯空白忽略（不变成整串高亮）")
// 同义展开（搜「日本」命中 JP-TYO-01）没有字面落点 —— 描色不硬凑，这里返回空。
eq(highlightRanges("JP-TYO-01", ["日本"]), [], "没有字面落点的命中不给区间（不硬凑）")

if (failed) {
  console.error(`\n${failed} 处不符`)
  process.exit(1)
}
console.log("搜索口径：全部通过")
