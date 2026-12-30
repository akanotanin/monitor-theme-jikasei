import type { Node } from "@/lib/api"
// ★相对路径（不是 `@/lib/globe`）：src/lib 下的单测是 `node xxx.test.ts` 直接跑的
// （Node 自己剥类型），而 Node 不认 tsconfig 里那个 `@/` 别名 —— 值导入一律写相对路径，
// 类型导入保留别名（会被剥掉，不影响运行）。本仓库已有的 lib 互引用也都是这么写的。
import { continentOf, regionOf } from "./globe.ts"
import { remarkChips } from "./notes.ts"
import { CITY_HINTS, CONTINENT_LABEL, COUNTRY_CONTINENT } from "./world.ts"

/**
 * 顶栏右上角那个搜索框的口径：一台机器只要**名称 / 地区 / 系统**里有一处命中就算中。
 *
 * 三处的取值：
 *   名称 —— `node.name`（含站长写的中文城市名，如「测试节点·东京」）；
 *   地区 —— 与地球那套同一个来源（`regionOf`：地区键、城市英文名、国家码），外加**节点所属分组**；
 *   系统 —— `node.os`（如 `Debian GNU/Linux 12 (bookworm)`）。
 *
 * ★**中文/英文/代码都能搜**（这一版的重点）：访客写「东京」，站长那张表里写的是 `Tokyo`；
 * 访客写「日本」，机器上是 `JP`。所以除了原样子串匹配，每个关键词还会**展开成一族同义词**再匹配：
 *   ① 城市：直接问地球那张 `CITY_HINTS`（它本来就同时收了中文名、英文名与三字码，如
 *      `/东京|東京|TOKYO|TYO/`）—— 表是同一张，地球认得出的城市搜索就认得出，不会各写一套；
 *      那张表里的中文写法还会摊进每台机器的可搜文本，于是站长用英文起名（`JP-TYO-01`）时，
 *      访客打「东」「东京」「TYO」一样搜得到；
 *   ② 国家：`WORD_FAMILIES` 里一族一族写着（`["日本","japan","jpn","jp"]`），节点的国家码
 *      会把它那一族的词都摊进可搜文本里，于是两个方向都通；
 *   ③ 洲/大区：`["欧洲","europe","eu"]` 这样的族，另配一张 `AREA_CODES`（洲/大区 → 国家码）——
 *      站长没写分组、机器在德国，搜「欧洲」也要能捞出来。其中六个洲的国家码**从洲筛选那张
 *      `COUNTRY_CONTINENT` 现推**（单一来源）：地球把土耳其归欧洲、把巴拿马归北美，搜「欧洲」
 *      「北美」也必须是同一口径，不能地球筛得到、搜索却搜不到。`AREA_CODES` 只额外补
 *      跨洲大区（中东）。
 *
 * 短码（≤3 个拉丁字符，如同族词里的 `de`/`jp`/`us`）按**词边界**匹配，其余按子串：不然搜「德国」
 * 展开出来的 `de` 会把每台跑 Debian 的机器都算成德国的（实测过这个假命中）。访客自己打的那串词
 * 仍按子串，所以 `deb` 照样能搜到 `Debian`。
 *
 * 关键词按空白（半角/全角都认）拆开，**全都要命中**（AND）：`东京 debian` 这样把地区与系统
 * 叠起来写，命中数会一路收窄到那一台。大小写不敏感（`debian` / `DEBIAN` 等价）。
 *
 * 不匹配的就这些以外的字段（价格、到期、CPU 型号……）：搜索结果要能对上页面上看得见
 * 的那几样，搜到一台却看不出它为什么中，比搜不到更让人困惑。
 *
 * ★**备注是显式开关**（`searchNodes(..., { remarks: true })`，2026-12-24）：备注徽标只在
 * 某些卡片形态与「备注显示位置」下才摊在卡面上（detailed / classic / latency / wide，
 * 且 remarksOnCards；plain 与 compact 的行里没有）—— 所以由调用方（App）按当前档传这个
 * 开关，卡面看得见备注才收进搜索；卡面不摊备注的档搜不到它们。命中处同样在备注徽标上描色
 * （RemarkChips 里走 TextHighlight）。私有两枚随登录态下发，匿名访客手上根本没有这个字段。
 */
export type SearchResult = {
  /** 命中之后该显示的那几台；没在搜时就是原样。 */
  shown: Node[]
  /** 搜索框里那串词（原样留着，报空态时要原样回显给访客）。 */
  query: string
  /** 拆好的关键词（小写）。 */
  terms: string[]
  /** 在搜吗（关键词非空）。 */
  active: boolean
  /** 命中台数。 */
  hit: number
  /** 搜之前在看的台数（用来告诉访客「几台里中了几台」）。 */
  total: number
}

/**
 * 词族：同一族里的词互相代替。一律小写（中文不受影响）。
 * 第一项是访客最常见的中文写法，后面是英文写法与国家码 —— 顺序只影响可读性，不影响匹配。
 */
const WORD_FAMILIES: string[][] = [
  // 洲与大区
  ["欧洲", "europe", "eu"],
  ["亚洲", "asia"],
  ["东亚", "east asia"],
  ["东南亚", "southeast asia", "south east asia", "asean"],
  ["南亚", "south asia"],
  ["中东", "middle east"],
  ["北美", "north america"],
  ["美西", "west us", "us west"],
  ["美东", "east us", "us east"],
  ["南美", "south america", "latin america"],
  ["大洋洲", "oceania"],
  ["非洲", "africa"],
  // 国家：中文名 / 英文名 / 国家码（码会被摊进节点文本，所以两个方向都通）
  ["中国", "china", "cn"],
  ["香港", "hong kong", "hk"],
  ["台湾", "taiwan", "tw"],
  ["日本", "japan", "jpn", "jp"],
  ["韩国", "korea", "south korea", "kr"],
  ["新加坡", "singapore", "sg"],
  ["印度", "india", "in"],
  ["马来西亚", "malaysia", "my"],
  ["泰国", "thailand", "th"],
  ["越南", "vietnam", "vn"],
  ["印尼", "indonesia", "id"],
  ["菲律宾", "philippines", "ph"],
  ["阿联酋", "uae", "united arab emirates", "ae"],
  ["以色列", "israel", "il"],
  ["土耳其", "turkey", "tr"],
  ["英国", "uk", "united kingdom", "britain", "england", "gb"],
  ["爱尔兰", "ireland", "ie"],
  ["德国", "germany", "de"],
  ["法国", "france", "fr"],
  ["荷兰", "netherlands", "holland", "nl"],
  ["西班牙", "spain", "es"],
  ["意大利", "italy", "it"],
  ["波兰", "poland", "pl"],
  ["瑞典", "sweden", "se"],
  ["挪威", "norway", "no"],
  ["芬兰", "finland", "fi"],
  ["丹麦", "denmark", "dk"],
  ["瑞士", "switzerland", "ch"],
  ["奥地利", "austria", "at"],
  ["捷克", "czech", "czechia", "cz"],
  ["乌克兰", "ukraine", "ua"],
  ["罗马尼亚", "romania", "ro"],
  ["俄罗斯", "russia", "ru"],
  // ★ 美国族里**不能**放裸 `america`：它是 north/south/latin america 的子串，会把加拿大、巴西、
  //   智利…整片美洲都算成「美国」（2026-12-30 二审实测 11 台美洲机全中）。访客手打 america 仍按
  //   原样子串命中，只是不再由「美国/usa」扩散出来（全美洲请分别搜北美/南美）。
  ["美国", "usa", "united states", "us"],
  ["加拿大", "canada", "ca"],
  ["墨西哥", "mexico", "mx"],
  ["巴西", "brazil", "br"],
  ["阿根廷", "argentina", "ar"],
  ["澳大利亚", "australia", "au"],
  ["新西兰", "new zealand", "nz"],
  ["南非", "south africa", "za"],
]

/**
 * 洲/大区 → 国家码：搜「欧洲」时，**没写分组**但机器在德/荷/英/法的也要中。
 * 六个洲的名单**不住在这里** —— 从 world.ts 的 `COUNTRY_CONTINENT` 现推（与地球洲筛选同一口径，
 * 漏一个国家或土耳其这类跨洲口径漂了，两边会同时变）；这里只补跨洲、跨大区的额外归类（中东）。
 * 美西/美东那种一国之内的分区**不进这张表**：它们只按字面（分组名）匹配，
 * 不然搜「美西」会把全美国的机器都算进来。
 */
const CONTINENT_CODES: Record<string, string[]> = (() => {
  const out: Record<string, string[]> = {}
  for (const [code, key] of Object.entries(COUNTRY_CONTINENT)) (out[CONTINENT_LABEL[key]] ??= []).push(code.toLowerCase())
  return out
})()
const AREA_CODES: Record<string, string[]> = {
  ...CONTINENT_CODES,
  // 跨洲/跨大区归类：表里西亚国家都算中东（埃及按洲表归非洲，不算中东）。
  中东: ["ae", "sa", "qa", "kw", "bh", "om", "il", "jo", "tr"],
}

/** 族里所有**带空格**的词（`west us` / `hong kong` / `north america`…）——拆词时要护着它们。 */
const PHRASE_WORDS = new Set(WORD_FAMILIES.flat().filter((word) => word.includes(" ")))

/** 一个词落在哪一族里（不在任何族里就是空数组）。族里的词都是小写。 */
function familyWordsOf(word: string): string[] {
  const w = word.toLowerCase()
  for (const family of WORD_FAMILIES) if (family.includes(w)) return family
  return []
}

/**
 * 一个城市认得的所有写法：英文名、**中文写法**（从正则里抠的汉字段）、以及正则里那几个
 * 2~3 个大写字母的**三字码**（`\b(TYO|TOKYO)\b` → `TYO`）。三个来源都出自地球那张表，
 * 不另抄一份 —— 表里加城市，搜索这边自动跟上。
 */
const CITY_ALIASES = CITY_HINTS.map((hint) => {
  const src = hint.match.source
  const cjk = src.match(/[\u4e00-\u9fff]+/g) ?? []
  const codes = (src.match(/\\b\(([^)]*)\)\\b/)?.[1] ?? "").split("|").filter((word) => /^[A-Z]{2,3}$/.test(word))
  return { name: hint.name, aliases: [hint.name, ...cjk, ...codes] }
})

/**
 * 关键词算不算某个别名的**前缀**（只往这个方向放宽）：
 *   `tok`/`TY` → `Tokyo`/`TYO`、`东` → `东京`、`圣` → `圣何塞`。
 * 反过来（别名是关键词的前缀）**不算** —— 那正是之前那个假命中：搜整串名称「东京一号」时，
 * 「东京」是它的前缀，于是整个东京的机器都被当成同义词捞出来了。
 * 拉丁别名要两个字符起（`t` 这种一个字母太泛，等于没筛）；中文一个字就够（`东`）。
 */
function isCityPrefix(alias: string, term: string): boolean {
  if (!alias.toLowerCase().startsWith(term)) return false
  return /[\u4e00-\u9fff]/.test(term) ? true : term.length >= 2
}

/** 某个城市（英文名）的中文写法：`Tokyo` → `东京`/`東京`，`San Jose` → `圣何塞`。 */
function cjkOfCity(city: string): string[] {
  if (!city) return []
  return [...new Set(CITY_ALIASES.filter((one) => one.name === city).flatMap((one) => one.aliases.filter((alias) => /[\u4e00-\u9fff]/.test(alias))))]
}

/** 这个国家码落在哪些洲里（洲名连同英文写法一起摊进可搜文本：搜「北美」「north america」都该中）。 */
function areasOf(code: string): string[] {
  const c = code.toLowerCase()
  const out: string[] = []
  for (const [area, codes] of Object.entries(AREA_CODES)) {
    if (codes.includes(c)) out.push(...familyWordsOf(area))
  }
  return out
}

/** 拆关键词：全角/不换行空格先换成半角，再按空白拆，去掉空片段、统一小写。 */
export function searchTerms(query: string): string[] {
  const whole = query.replace(/[\u3000\u00a0]/g, " ").trim().toLowerCase()
  // 整串本身就是一个带空格的族词（`west us` / `hong kong` / `north america`）时**别拆**：
  // 拆成两个词就再也拼不回那个短语了（`west us` 拆开只剩两个谁也不认的词）。
  if (PHRASE_WORDS.has(whole)) return [whole]
  return whole.split(/\s+/).filter(Boolean)
}

export type SearchOptions = {
  /** 把卡面可见的备注（私有在前、公有在后，见 @/lib/notes 的 remarkChips）也收进搜索文本。 */
  remarks?: boolean
  /** 这一档卡面最多摊几枚备注（宽卡底注只画前 3 枚）：搜索只收看得见的那些，超出部分不命中。 */
  remarkLimit?: number
}

/** 一台机器**能被搜到的全部文本**（小写）。导出它是为了让单测逐字钉住都收了哪些字段。 */
export function searchText(node: Node, opts?: SearchOptions): string {
  const region = regionOf(node)
  const code = (node.country || "").trim().toUpperCase()
  const zone = region ? continentOf(region) : null
  return [
    node.name,
    node.group ?? "",
    node.os,
    // 国家码两种写法都收（hub 给的是大写 ISO，访客手打可能是小写）。
    code,
    // 这个码所在那一族的全部词：中文名 + 英文名 + 码 —— 于是「日本」「japan」「jp」都搜得到它。
    ...familyWordsOf(code),
    // 这个码落在哪些洲里（含英文写法）：搜「欧洲」「north america」也要中，哪怕站长没写分组。
    ...areasOf(code),
    // 表外国家码 + 城市线索（regionOf 兜出了落点）：洲由 continentOf 从落点/国家表得出 ——
    // 与地球洲筛选同一口径，地球筛得到的那台，搜洲名也要搜得到。
    ...(zone ? familyWordsOf(CONTINENT_LABEL[zone]) : []),
    // 这个城市的中文写法（东京/東京、圣何塞…）：站长用英文给机器起名时，访客打「东」也要中。
    ...cjkOfCity(region?.city ?? ""),
    // 城市只认得出英文名（CITY_HINTS 的第三项）——中文城市名本来就在名称/分组里，上面已经收了。
    region?.label ?? "",
    region?.city ?? "",
    ...(opts?.remarks ? remarkChips(node).slice(0, opts.remarkLimit).map((c) => c.text) : []),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
}

/** 一段文本里有没有这个词：短码按词边界（`de` 不许命中 `debian`），其余按子串。 */
function matchesWord(text: string, word: string): boolean {
  if (word.length <= 3 && /^[a-z0-9]+$/.test(word)) return new RegExp(`\\b${word}\\b`).test(text)
  return text.includes(word)
}

/**
 * 一个关键词对应的一组匹配器：**原样**那一枚排在最前（访客打的词永远按子串匹配，
 * 于是 `deb` 照样命中 `Debian`），后面是展开出来的同族词与城市名（按上面那条规则）。
 * 这一组之间是「或」的关系，词与词之间是「且」。
 *
 * ★ 以前这里还会把「洲名 → 洲内国家码」摊成一堆短码匹配器（搜「亚洲」就加上 `am`/`in`/`id`…）。
 *   2026-12-30 补全洲表后实测这招会误伤：「Frankfurt am Main」里的单词 `am` 命中亚美尼亚码 `AM`
 *   → 搜「亚洲 / asia」把法兰克福的机器也捞出来。其实每台机器的可搜文本里已经由 `areasOf(code)`
 *   摊进了本洲的名字（洲名/英文/缩写），短码匹配器纯属多余，已删；只保留同族词与城市名。
 */
type Matcher = (_node: Node, text: string) => boolean

function matchersFor(term: string): Matcher[] {
  const t = term.toLowerCase()
  const out: Matcher[] = [(_node, text) => text.includes(t)]
  const extra = new Set<string>()
  // ① 同族词（国家 / 洲 / 大区）
  for (const word of familyWordsOf(t)) extra.add(word)
  // ② 城市：名字 / 中文写法 / 三字码，**前缀也算**（`tok`、`TY` → 东京；`东` → 东京、`圣` → 圣何塞）
  for (const city of CITY_ALIASES) {
    if (city.aliases.some((alias) => isCityPrefix(alias, t))) extra.add(city.name.toLowerCase())
  }
  extra.delete(t)
  for (const word of extra) {
    // ★ 二字国家码只能撞在 node.country 上，不能拿整段文本做词边界匹配：`in` / `no` / `it` / `my` /
    //   `de` 这些同族短码会把名字里的普通英文词（Backup **in** Tokyo、**No**.1 Box、**IT**-Support、
    //   **my** server、Rio **de** Janeiro）算成对应国家（2026-12-30 三审实测一搜就中）。国家字段本来
    //   就在 searchText 里、且国家正常时中文/英文国名那几枚长词照旧按文本命中，所以短码只认字段值。
    if (/^[a-z]{2}$/.test(word)) out.push((node) => (node.country || "").trim().toLowerCase() === word)
    else out.push((_node, text) => matchesWord(text, word))
  }
  return out
}

/**
 * 名称里所有命中词的**字面区间**（合并重叠、排好序）—— 搜索命中处描色用它（见 Highlight 组件）。
 *
 * 只认字面出现（大小写不敏感）：同义词展开（搜「日本」命中名叫 `JP-TYO-01` 的机器那种）没有
 * 可描的位置，不硬凑 —— 「描了半截不对的词」比不描更让人困惑。多个词各自找、区间重叠就合并；
 * 返回 UTF-16 下标（slice 直接用，汉字都在 BMP 上）。空词忽略。
 */
export function highlightRanges(text: string, terms: string[]): [number, number][] {
  const lower = text.toLowerCase()
  const spans: [number, number][] = []
  for (const term of terms) {
    // 空词与纯空白忽略：搜词侧本来就会滤掉它们，这里再兜一道 —— 万一漏进来，
    // 纯空白会几乎处处命中、把整串名字涂满。
    if (!term.trim()) continue
    let from = 0
    for (;;) {
      const at = lower.indexOf(term, from)
      if (at < 0) break
      spans.push([at, at + term.length])
      from = at + Math.max(1, term.length)
    }
  }
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const out: [number, number][] = []
  for (const [s, e] of spans) {
    const last = out[out.length - 1]
    if (last && s <= last[1]) last[1] = Math.max(last[1], e)
    else out.push([s, e])
  }
  return out
}

/** 按关键词收窄一组节点。空词＝没在搜（原样返回，连数组都不必重建）。 */
export function searchNodes(nodes: Node[], query: string, opts?: SearchOptions): SearchResult {
  const terms = searchTerms(query)
  if (terms.length === 0) {
    return { shown: nodes, query, terms, active: false, hit: nodes.length, total: nodes.length }
  }
  const matchers = terms.map(matchersFor)
  const shown = nodes.filter((node) => {
    const text = searchText(node, opts)
    // 词之间「且」：每个词那一组里命中一枚就算这个词过了。
    return matchers.every((group) => group.some((match) => match(node, text)))
  })
  return { shown, query, terms, active: true, hit: shown.length, total: nodes.length }
}
