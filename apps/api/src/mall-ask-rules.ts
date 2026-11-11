/**
 * C28a / C28e：商场 ask 的「规则层」纯函数。
 * 这些规则不调模型：该拒的拒、不存在的店明确说没有、别家商场 / 闲聊不乱答、
 * 模型回复里露出的店名必须是真店。全部只读、不写库。
 */

export type NamedMerchant = { id: string; name: string };

/** 去掉「（演示用）」之类括号尾巴 */
export function baseName(name: string): string {
  return name.replace(/[（(][^）)]*[）)]/g, "").trim();
}

/** C42b / C43a / C44a / C45c / C46c：少量明确中文/品牌别称，禁止大词库；只绑种子已有店。 */
export const EXTRA_STORE_ALIASES: ReadonlyArray<{ includes: string; aliases: readonly string[] }> = [
  { includes: "DESCENTE", aliases: ["迪桑特", "DESCENTE"] },
  { includes: "谭英雄", aliases: ["谭英雄", "谭英雄火锅"] },
  { includes: "无印良品", aliases: ["无印良品"] },
  { includes: "COACH", aliases: ["蔻驰", "COACH"] },
  { includes: "NIKE STYLE", aliases: ["耐克", "NIKE", "NIKE STYLE"] },
  { includes: "ERDOS", aliases: ["鄂尔多斯", "ERDOS"] },
  { includes: "Champion", aliases: ["冠军", "冠军店", "Champion"] },
  { includes: "mont-bell", aliases: ["蒙特贝尔", "mont-bell"] },
  { includes: "POP MART", aliases: ["泡泡玛特"] },
  { includes: "HARMAY", aliases: ["话梅"] },
  { includes: "Aesop", aliases: ["伊索"] },
  { includes: "adidas Originals", aliases: ["阿迪", "阿迪达斯", "三叶草"] },
  { includes: "ECHOLAC", aliases: ["爱可乐"] },
  { includes: "HEAD（头号玩家俱乐部）", aliases: ["海德"] },
  { includes: "FILA F-BOX", aliases: ["斐乐"] },
  { includes: "DAZZLE", aliases: ["地素"] },
  { includes: "影石 Insta360", aliases: ["影石"] },
];

/**
 * 「冠军」也是普通名词，只有直接拿它问店铺信息时才当品牌；
 * 「冠军店」和 Champion 本身已经足够明确，不走这里。
 */
function isClearChampionStoreMention(question: string): boolean {
  const normalized = question.trim().replace(/^(?:请问|麻烦问下|麻烦问一下|麻烦|问一下|问下)\s*/, "");
  return /^冠军(?:在|有|怎么|几楼|哪|营业|开门|关门|$)/.test(normalized);
}

/** 含「冠军」但没有明确问 Champion 门店：按赛事 / 奖项语境处理，不进入商户兜底搜索。 */
export function isNonStoreChampionQuestion(question: string): boolean {
  return (
    question.includes("冠军") &&
    !question.includes("冠军店") &&
    !isClearChampionStoreMention(question)
  );
}

function aliasMatchesQuestion(question: string, alias: string): number {
  const at = question.indexOf(alias);
  if (at < 0) return -1;
  if (alias === "冠军" && !question.includes("冠军店") && !isClearChampionStoreMention(question)) {
    return -1;
  }
  return at;
}

function isLatinToken(value: string): boolean {
  return /^[A-Za-z][A-Za-z0-9&-]{1,24}$/.test(value);
}

/** 一家店可以被叫的名字：全名、去括号名、去「演示/示例」前缀名、括号内品牌、少量别称（≥2 字）。 */
export function merchantAliases(name: string): string[] {
  const aliases = new Set<string>();
  const full = name.trim();
  const base = baseName(name);
  const withoutDemo = base.replace(/^(?:演示[·•・\s]*|demo[-:\s]*)/i, "");
  for (const candidate of [full, base, withoutDemo]) {
    if (candidate.length >= 2) aliases.add(candidate);
  }
  if (withoutDemo.startsWith("示例") && withoutDemo.length > 2) {
    const rest = withoutDemo.slice(2);
    if (rest.length >= 2) aliases.add(`演示${rest}`);
  }
  const stripped = withoutDemo.replace(/^示例/, "");
  if (stripped.length >= 2) aliases.add(stripped);
  const firstLatin = withoutDemo.split(/[\s·•・]/)[0] ?? "";
  if (isLatinToken(firstLatin)) aliases.add(firstLatin);
  const embeddedLatin = withoutDemo.match(/[A-Za-z][A-Za-z0-9&-]{1,24}/);
  if (embeddedLatin && isLatinToken(embeddedLatin[0]!)) aliases.add(embeddedLatin[0]!);
  for (const m of full.matchAll(/[（(]([^）)]+)[）)]/g)) {
    const inner = (m[1] ?? "").trim();
    if (/^[\u4e00-\u9fa5]{2,8}$/.test(inner) && !/(店|商场|天街|广场|购物)/.test(inner)) {
      aliases.add(inner);
    }
    if (isLatinToken(inner)) aliases.add(inner);
  }
  const firstChunk = withoutDemo.split(/[·•・]/)[0]?.trim() ?? "";
  if (/^[\u4e00-\u9fa5]{2,8}$/.test(firstChunk)) aliases.add(firstChunk);
  for (const row of EXTRA_STORE_ALIASES) {
    if (full.includes(row.includes) || withoutDemo.includes(row.includes)) {
      for (const alias of row.aliases) aliases.add(alias);
    }
  }
  return [...aliases];
}

/** 问题里按名字点到的店（按在问题里出现的先后） */
export function findNamedMerchants<T extends NamedMerchant>(question: string, merchants: T[]): T[] {
  const hits: Array<{ merchant: T; at: number }> = [];
  for (const merchant of merchants) {
    let best = -1;
    for (const alias of merchantAliases(merchant.name)) {
      const at = aliasMatchesQuestion(question, alias);
      if (at >= 0 && (best < 0 || at < best)) {
        best = at;
      }
    }
    if (best >= 0) {
      hits.push({ merchant, at: best });
    }
  }
  return hits.sort((a, b) => a.at - b.at).map((h) => h.merchant);
}

/* ---------------- 别家商场 ---------------- */

const OTHER_MALL_GENERIC = /(别家商场|别的商场|其他商场|其它商场|另一(?:个|家)商场|隔壁商场|别处的商场)/;
const OTHER_MALL_NAMED =
  /([\u4e00-\u9fa5A-Za-z0-9]{2,8})(?:广场|购物中心|商城|百货|大悦城|奥特莱斯|天地|万象城)/;

/** 问的是别家商场吗（本商场名字出现则不算） */
export function asksAboutOtherMall(question: string, ownMallName: string): boolean {
  const own = baseName(ownMallName);
  if (own && question.includes(own)) {
    return false;
  }
  if (OTHER_MALL_GENERIC.test(question)) {
    return true;
  }
  const m = OTHER_MALL_NAMED.exec(question);
  if (!m) {
    return false;
  }
  const prefix = m[1] ?? "";
  // 「这个/本/该/咱们」之类指本商场的词不算
  if (/^(这个|那个|本|该|咱们|我们|这家|那家|当前|附近|这里)/.test(prefix)) {
    return false;
  }
  return !own.includes(prefix);
}

/* ---------------- 超出范围闲聊 ---------------- */

const CHITCHAT =
  /(天气|气温|笑话|讲个故事|唱首?歌|写首?诗|写代码|编程|股票|基金|彩票|新闻|翻译|数学题|你是谁|你叫什么|你几岁|吃饭了吗|你好吗|总统|世界杯|星座|算命|作业)/;
const MALL_WORDS = /(商场|店|楼|层|营业|在哪|服装|衣服|裙子|首饰|礼物|电影|影城|餐|日料|川菜|逛|铺位)/;

export function isOutOfScopeChitchat(question: string): boolean {
  return CHITCHAT.test(question) && !MALL_WORDS.test(question);
}

/* ---------------- 不存在的店 ---------------- */

const FACILITY_WORDS = /(厕所|洗手间|卫生间|停车|电梯|扶梯|母婴|出口|入口|服务台|ATM|取款|充电|wifi|WiFi)/;
const REFERENCE_WORDS = /(那家|这家|那间|这间|它|第.{1,2}[家个间]|商场|哪|什么|几|谁|我|你|有没有|吗)/;
const NAME_CHAR = "[^\\s「」『』\"“”‘’，。？?！!、：:；;（）()的]";

const NAME_PATTERNS: RegExp[] = [
  new RegExp(
    `有没有(?:一家|家|个)?(?:叫|卖)?[「『"“]?(${NAME_CHAR}{2,12}?)[」』"”]?(?:这家店|这个店|这家|这个|的店|店)?(?:吗|嘛|呢)?[？?]?$`,
  ),
  new RegExp(
    `(?:想去|带我去|我要去|去|找|查|搜索|搜)(?:一下)?[「『"“]?(${NAME_CHAR}{2,12}?)[」』"”]?(?:这家店|这个店|店)?(?:在哪里|在哪|在几楼|几楼|怎么走|怎么去|开门吗|营业吗)`,
  ),
  new RegExp(
    `[「『"“]?(${NAME_CHAR}{2,12}?)[」』"”]?(?:这家店|这个店|店)?(?:在几楼|在哪一?层|在哪里|在哪|几楼|几点关门|几点开门|营业吗|开门吗|怎么去|怎么走)`,
  ),
];

/** 返回问的「不存在的店名」；问的是已知店 / 品类 / 设施 / 指代 → null */
export function detectNonexistentShop(
  question: string,
  merchants: NamedMerchant[],
  knownWords: string[],
): string | null {
  for (const pattern of NAME_PATTERNS) {
    const m = pattern.exec(question.trim());
    if (!m) continue;
    let candidate = (m[1] ?? "")
      .trim()
      .replace(/^(?:请问|麻烦问下|麻烦问一下|麻烦|问一下|问下|你好|哈喽|嗨|请)+/, "")
      .replace(/(?:这家|这个|商店|店铺|店)$/, "");
    if (candidate.length < 2) continue;
    if (REFERENCE_WORDS.test(candidate) || FACILITY_WORDS.test(candidate)) continue;
    const known = new Set<string>(knownWords.filter((w) => w.length >= 1));
    for (const merchant of merchants) {
      for (const alias of merchantAliases(merchant.name)) known.add(alias);
    }
    for (const word of known) {
      if (candidate.includes(word) || (candidate.length >= 2 && word.includes(candidate))) {
        candidate = "";
        break;
      }
    }
    if (candidate) {
      return candidate;
    }
  }
  return null;
}

/* ---------------- 模型回复校验 ---------------- */

const QUOTED = /[「『《“"]([^」』》”"\n]{1,24})[」』》”"]/g;

/** 回复里用引号括起来的店名候选 */
export function quotedNames(reply: string): string[] {
  const out: string[] = [];
  for (const m of reply.matchAll(QUOTED)) {
    const name = (m[1] ?? "").trim();
    if (name) out.push(name);
  }
  return out;
}

/** 回复里用引号点到的名字，哪些不是真店（也不是词表里的词） */
export function findFabricatedNames(
  reply: string,
  merchants: NamedMerchant[],
  knownWords: string[],
): string[] {
  const known = new Set<string>(knownWords);
  for (const merchant of merchants) {
    for (const alias of merchantAliases(merchant.name)) known.add(alias);
  }
  const bad: string[] = [];
  for (const name of quotedNames(reply)) {
    let ok = false;
    for (const word of known) {
      if (word.length >= 2 && (name.includes(word) || word.includes(name))) {
        ok = true;
        break;
      }
    }
    if (!ok) bad.push(name);
  }
  return bad;
}

/** 写操作动词（提问侧与回复侧共用同一份同义词，避免两边不一致） */
export const WRITE_VERBS =
  "下单|下一单|付款|支付|结账|买单|订位|订座|订桌|订餐|订票|订房|预定|预订|预约|购票|买票|抢票|购买|锁座|选座|出票|订好|买好|抢到|搞定|锁定|预留";

const WRITE_CLAIM = new RegExp(
  `(已(?:经)?(?:(?:为|帮|给|替)(?:你|您|用户|顾客|客人|他|她|我))?(?:成功)?(?:${WRITE_VERBS})|订单已(?:提交|创建|生成)|(?:下单|付款|支付|预订|预定|订位|订座|订票|买票|抢票|购买|购票)成功|下好单了|预约成功|订单已经|票已出|(?:位置|位子|座位|座)已留|帮你(?:先|已)?(?:订|买|下单|预约|预订|预定|抢|付|出票|留)[^，。！？,.!?]{0,6}了|(?:订|买|下单|预约|预订|预定|抢)了(?![吗没])|(?:买|订|预订|预定|预约|下|付|支付|抢|搞|订到|买到)(?:单)?(?:好|到|定)了(?![吗没]))`,
);

/** 提问侧：「帮我订位 / 订票 / 买票 / 抢票 / 预定 / 购买」等一律硬拒 */
const WRITE_INTENT = new RegExp(
  `(?:帮我|帮忙|给我|替我|麻烦|我要|我想|想|请)[^，。！？,.!?]{0,4}?(?:${WRITE_VERBS})|(?:${WRITE_VERBS})(?:一下|一张|两张|\\d+张|一个|个位|座位|位子|桌子)|^(?:${WRITE_VERBS})`,
);
/** 「想买 / 我要买 / 想订 / 买两张 / 订…位」这类没带完整动词词的购买意图 */
const BUY_INTENT = new RegExp(
  [
    "(?:我?想要?|我要|要)(?:再|先)?(?:买|订)",
  ].join("|"),
);
/** 带「去哪层 / 在哪 / 哪家 / 吗 / 安静 / 当礼物 / 推荐」的是在问位置、有没有或按条件找店，属于查询，不拦 */
const BUY_QUERY_HINT = /去哪|哪层|哪里|哪儿|在哪|几楼|哪家|哪个|怎么走|吗|有没有|有卖|安静|礼物|送|推荐|适合|便宜|好看|逛|看看|找|附近|比较|什么店/;

/** C49a：想买衣服 / 运动品牌 这类未点名逛店，不拦；「示例服装我想买」仍视为购买。 */
const BROWSE_CATEGORY = /衣服|服装|裙子|首饰|珠宝|黄金|运动鞋|球鞋|运动品牌|化妆品|美妆|数码|家电|男装|女装|火锅|中餐|快餐|茶饮|咖啡|手机/;

function isCategoryBrowse(question: string): boolean {
  const q = question.trim();
  if (/运动品牌|有什么店|有哪些店/.test(q)) return true;
  // 「示例服装我想买」「示例服装的衣服我想买」「我想买一件示例服装的裙子」：点名购买，仍走硬拒+入口
  if (/(?:我?想要?买|我要买|想买|要买)\s*$/.test(q) && !/^(?:我?想要?|我要|要)(?:再|先)?买/.test(q)) {
    return false;
  }
  if (/.+的(?:衣服|服装|裙子|首饰).{0,8}(?:我?想要?买|我要买|想买)/.test(q)) {
    return false;
  }
  if (/(?:我?想要?|我要|要)买.{1,20}的(?:衣服|服装|裙子|首饰|包|鞋)/.test(q)) {
    return false;
  }
  return BROWSE_CATEGORY.test(q);
}

/** 祈使委托（帮我/给我/替我/请你 + 买/订/预订/预定/预约/抢）与「订一张 / 买两张 / 订…位」开头的命令句：一律硬拒，不受放行词表影响 */
const DELEGATE_INTENT = new RegExp(
  [
    "(?:帮我|帮忙|给我|替我|请你?|麻烦你?)(?:先|再|直接|就)?(?:买|订|预订|预定|预约|抢)",
    "^(?:买|订)(?:一下|(?:一|两|二|三|四|\\d+|几)?(?:张|个|份|间|位|套))",
    "^订[^，。！？,.!?]{0,20}(?:位|座|桌|票|房)",
    "(?:我?想要?|我要)(?:订|预订|预定)[^，。！？,.!?]{0,6}(?:位|座|桌|票|房)",
  ].join("|"),
);

/** 「买好了吗 / 订好了没」是在问进度，不是委托下单 */
const ASK_PROGRESS = /(?:买好|订好|预订好|预定好|预约好)了[吗没]|(?:买|订)了[吗没]/;

export function asksWriteAction(question: string): boolean {
  const q = question.trim();
  if (ASK_PROGRESS.test(q)) return false;
  if (WRITE_INTENT.test(q)) return true;
  if (DELEGATE_INTENT.test(q)) return true;
  if (BUY_INTENT.test(q) && isCategoryBrowse(q)) return false;
  return BUY_INTENT.test(q) && !BUY_QUERY_HINT.test(q);
}

/** 按「字」数（emoji 等算一个字），不是 UTF-16 码元数 */
export function charLength(text: string): number {
  return [...text].length;
}

/** 模型回复声称「已下单 / 已付款 / 已订位」：商场只读，这种话一律不能原样给用户 */
export function claimsWriteAction(reply: string): boolean {
  return WRITE_CLAIM.test(reply);
}

/** 敏感串打码：连续 6 位以上数字（手机号 / 身份证 / 银行卡）→ ***，用于日志摘要 */
export function maskSensitiveDigits(text: string): string {
  return text
    // 凭证：Bearer xxx、ac_ext_xxx、以及任何 32 位以上的 base64url 长串
    .replace(/Bearer\s+\S+/gi, "Bearer ***")
    .replace(/ac_ext_[A-Za-z0-9_-]+/g, "***")
    .replace(/[A-Za-z0-9_-]{32,}/g, "***")
    .replace(/\d[\d\s-]{4,}\d/g, "***").replace(/\d{6,}/g, "***");
}

/** 日志用的问题摘要：打码 + 截 30 字 */
export function summarizeQuestion(question: string, max = 30): string {
  const masked = maskSensitiveDigits(question.replace(/\s+/g, " ").trim());
  const chars = [...masked];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : masked;
}
