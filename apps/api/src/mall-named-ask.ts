/**
 * C32a：点名一家薄店（店名 / 唯一品类），不走对比。
 * 多家同名不乱选；「有没有服装和首饰店」这类只问有没有的句子不进对比。
 */

import { asksExistenceOnly, detectCategory } from "./mall-memory";
import { baseName, findNamedMerchants, merchantAliases } from "./mall-ask-rules";

export type NamedShopLike = {
  id: string;
  name: string;
  type: string;
  tags?: string[];
};

export type NamedShopResolution<T extends NamedShopLike> =
  | { kind: "none"; shops: T[] }
  | { kind: "one"; shops: T[] }
  | { kind: "many"; shops: T[] }
  | { kind: "ambiguous"; shops: T[] };

export { asksExistenceOnly };

/** 用户点名要商场去问那一家（问问 / 问一下 / 帮我问） */
export function asksNamedShopAsk(text: string): boolean {
  if (asksExistenceOnly(text)) return false;
  return /(问问|问一下|帮我问)/.test(text);
}

export const NAMED_SHOP_NOT_FOUND = "没找到这家店";

/**
 * C33d：「问问 XX 店…」点名的店在本商场可发现列表里找不到（含未上架）→ 返回 XX 店，否则 null。
 * 不区分「没有这家」和「有但没上架」，对外一律没找到。
 */
export function detectMissingNamedShop(
  question: string,
  merchants: Array<{ name: string; tags?: string[] }>,
  knownWords: string[],
): string | null {
  if (!asksNamedShopAsk(question)) return null;
  const m = /(?:问问|问一下|帮我问)(?:一下)?\s*[「『“"]?([^，。、,？?！!\s「」『』“”"]{1,16}?店)/.exec(question);
  if (!m) return null;
  const candidate = (m[1] ?? "").trim().replace(/^(?:问|一下)+/, "");
  const core = candidate.replace(/(?:商店|店铺|店)$/, "");
  if (core.length < 1) return null;
  if (/(那家|这家|那间|这间|它|第.{1,2}[家个间]|哪|什么|每|各|两|几|这|那)/.test(core)) return null;
  const known = new Set<string>(knownWords.filter((w) => w.length >= 1));
  for (const merchant of merchants) {
    for (const alias of merchantAliases(merchant.name)) known.add(alias);
    for (const tag of merchant.tags ?? []) known.add(tag);
  }
  for (const word of known) {
    if (!word) continue;
    // 店名比品类长（暗格数码）不能因为带了「数码」就当成已有的品类店
    if (core === word || (word.length > core.length && word.includes(core))) return null;
  }
  return candidate;
}

/** 「问问首饰店」是品类；「问问暗格数码店」是店名，不能按品类把所有数码店抓进来 */
function mentionsBareCategoryShop(question: string, category: string): boolean {
  const stripped = question.replace(/请问|帮我问|问一下|问问|帮我/g, "");
  if (!stripped.includes(`${category}店`)) return false;
  return !new RegExp(`[\\u4e00-\\u9fa5A-Za-z0-9]${category}店`).test(stripped);
}

function genericOnly<T extends NamedShopLike>(merchants: T[]): T[] {
  return merchants.filter((m) => m.type === "generic");
}

function categoryHits<T extends NamedShopLike>(category: string, merchants: T[]): T[] {
  return merchants.filter((m) => {
    const tags = m.tags ?? [];
    return tags.includes(category) || m.name.includes(category);
  });
}

/**
 * 点名解析：店名精确/包含（沿用 findNamedMerchants 别名）；
 * 「首饰店」这类唯一品类也能直达；多家同名 → ambiguous。
 */
export function resolveNamedGenericShops<T extends NamedShopLike>(
  question: string,
  merchants: T[],
): NamedShopResolution<T> {
  const generics = genericOnly(merchants);
  const named = findNamedMerchants(question, generics);

  const grouped = new Map<string, T[]>();
  for (const shop of named) {
    const key = baseName(shop.name);
    const list = grouped.get(key) ?? [];
    list.push(shop);
    grouped.set(key, list);
  }
  for (const group of grouped.values()) {
    if (group.length > 1) {
      return { kind: "ambiguous", shops: group };
    }
  }

  if (named.length >= 2) {
    return { kind: "many", shops: named };
  }
  if (named.length === 1) {
    return { kind: "one", shops: named };
  }

  const category = detectCategory(question);
  if (category && mentionsBareCategoryShop(question, category)) {
    const hits = categoryHits(category, generics);
    if (hits.length === 1) {
      return { kind: "one", shops: hits };
    }
    if (hits.length > 1) {
      const names = new Set(hits.map((h) => baseName(h.name)));
      return names.size === 1
        ? { kind: "ambiguous", shops: hits }
        : { kind: "many", shops: hits };
    }
  }

  return { kind: "none", shops: [] };
}

export function formatAmbiguousShops(shops: Array<{ name: string }>): string {
  const names = shops.map((s) => `「${s.name}」`).join("、");
  return `有几家都能对上：${names}。你想问哪一家？`;
}

export const ASK_SHOP_TIMEOUT_MS = 8000;
export const ASK_SHOP_MAX_RETRY = 1;
export const SHOP_UNAVAILABLE_HINT = "这家暂时没回上，稍后再问";

export const ASK_SHOP_MAX_SUBQUESTIONS = 3;
export const MISSING_SHOP_ANSWER = "店家没提到";
export const TOO_MANY_SUBQUESTIONS_HINT = "一次最多问 3 个";

export type ShopQaItem = { question: string; answer: string };

export type SplitShopQuestions = {
  questions: string[];
  truncated: boolean;
};

/** 去掉「帮我问问首饰店」这类前缀，露出后面的小问题 */
export function stripNamedAskPrefix(text: string): string {
  return text
    .trim()
    .replace(/^(?:请你?)?(?:帮我)?(?:帮忙)?问问?(?:一下)?/, "")
    .replace(/^[\s「」『』"“”]+/, "")
    .replace(/^[^，。、,？?有没能多少几点简外链]{0,16}?店/, "")
    .replace(/^[，,：:\s]+/, "")
    .trim();
}

/**
 * 把一句拆成最多 3 个子问题（顿号 / 逗号 / 「还有」）。
 * 超过的丢掉并标 truncated，由调用方提示「一次最多问 3 个」。
 */
export function splitShopQuestions(text: string): SplitShopQuestions {
  const body = stripNamedAskPrefix(text);
  const raw = (body || text.trim())
    .split(/\s*(?:、|，|,|还有)\s*/)
    .map((part) => part.replace(/[？?]+$/g, "").trim())
    .filter((part) => part.length > 0);
  const unique: string[] = [];
  for (const part of raw) {
    const cleaned = part.replace(/\b(?:javascript|data):[^\s)）】>，。；]*/gi, "").trim();
    if (cleaned && !unique.includes(cleaned)) unique.push(cleaned);
  }
  const questions = unique.slice(0, ASK_SHOP_MAX_SUBQUESTIONS);
  if (questions.length === 0) {
    return { questions: [text.trim()].filter(Boolean), truncated: false };
  }
  return { questions, truncated: unique.length > ASK_SHOP_MAX_SUBQUESTIONS };
}

function sentencesOf(reply: string): string[] {
  return reply
    .split(/[。！？!\n]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}


/** 假模型无剧本时会回「【测试模型】收到：原话」，内部词剥掉后会变成对用户复读。 */
export const FAKE_ECHO_GUIDE =
  "我这边不做优惠活动，也不会发购买或优惠链接。我只能帮你搜店、介绍店和指路。想看哪类店，可以直接问有什么店，或说想买衣服。";

export function isFakeEchoReply(text: string): boolean {
  return /^收到：/.test(text.trim());
}

export function replaceFakeEchoReply(text: string): string {
  return isFakeEchoReply(text) ? FAKE_ECHO_GUIDE : text;
}

/** 去掉模型/店家回复里露馅的 markdown / 字段名 / localhost API 链接 */
export function sanitizeMallReply(raw: string): string {
  let s = raw;
  s = s.replace(/[^。；;！!？?\n]*\b(external_url|card_url|avatar_state)\b[^。；;！!？?\n]*/gi, "");
  s = s.replace(/https?:\/\/localhost(?::\d+)?[^\s)）】>]*/gi, "");
  s = s.replace(/\/?api\/agents\/[A-Za-z0-9_-]+\/card[^\s)）】>]*/gi, "");
  s = s.replace(/\*+/g, "");
  s = s.replace(/\b(?:javascript|data):[^\s】>，。；]*/gi, "");
  // C49a：顾客可见答复不露内部词；已核验入口说法保留。
  s = s.replace(/楼层部分未核（铺位 [^）]*）/g, "楼层待确认");
  s = s.replace(/楼层未核/g, "楼层待确认");
  s = s.replace(/未核楼层/g, "楼层待确认");
  s = s.replace(/尚未核楼层|没核楼层/g, "楼层待确认");
  s = s.replace(/未核\s*·\s*来源：Phase\d+\s*清单[^。；;]*/g, "楼层待确认");
  s = s.replace(/【测试模型】/g, "");
  s = s.replace(/测试模型/g, "");
  s = s.replace(/本商场可发现商家/g, "本商场的店");
  s = s.replace(/薄名片/g, "店卡");
  s = s.replace(/薄模板店家/g, "店家");
  s = s.replace(/Phase\s*\d+/gi, "");
  s = s.replace(/\bpending\b/gi, "");
  s = s
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/([。；;！!？?])\1+/g, "$1")
    .replace(/[ \t]+([。；;！!？?])/g, "$1")
    .trim();
  return s || "暂时没有合适的回答。";
}

/** 按问题主题收窄：只拿该主题该出现的词，避免「刻字」对上「营业时间」 */
const QUESTION_TOPICS: Array<{ test: RegExp; keys: string[] }> = [
  { test: /刻字/, keys: ["刻字"] },
  { test: /价格|多少钱|一档|区间/, keys: ["价格", "多少钱", "一档", "区间", "元", "块"] },
  { test: /小程序|外链|入口|官网/, keys: ["小程序", "外链", "入口", "官网"] },
  { test: /简介|介绍|什么样/, keys: ["简介", "介绍", "名片"] },
  { test: /营业|几点|关门|开门/, keys: ["营业", "关门", "开门", "几点"] },
  { test: /几楼|哪一?[层楼]|楼层|铺位/, keys: ["楼", "层", "铺位"] },
];

const GENERIC_MATCH_STOP = new Set([
  "示例",
  "首饰",
  "服装",
  "这家",
  "那家",
  "第二家",
  "第一家",
  "店家",
  "时间",
  "每天",
  "现在",
  "问问",
  "问一下",
]);

function matchKeysForQuestion(question: string): string[] {
  for (const topic of QUESTION_TOPICS) {
    if (topic.test.test(question)) {
      return topic.keys;
    }
  }
  const chars = question.replace(
    /[的了吗呢啊吧？?，,、。！!\s有没有能不能可以会在]/g,
    " ",
  );
  return [...new Set(
    chars
      .split(/\s+/)
      .map((w) => w.trim())
      .filter((w) => w.length >= 2 && !GENERIC_MATCH_STOP.has(w)),
  )];
}

/** 店家原文里对得上的句子；对不上写「店家没提到」，不编。出口过 sanitizeMallReply。 */
export function answerSubQuestions(
  questions: string[],
  shopReply: string,
  faqAnswers: Array<{ question: string; answer: string }> = [],
): ShopQaItem[] {
  // C33e：店主问答（问题店家那边已经匹配好）先用；只引用原文回答
  const sentences = sentencesOf(shopReply).filter((s) => !s.startsWith("店家问答「"));
  return questions.map((question) => {
    const faqHit = faqAnswers.find((f) => f.question === question);
    if (faqHit) {
      const cleaned = sanitizeMallReply(faqHit.answer);
      if (cleaned && cleaned !== "暂时没有合适的回答。") return { question, answer: cleaned };
    }
    const keys = matchKeysForQuestion(question);
    const hits = keys.length
      ? sentences.filter((sentence) => keys.some((key) => sentence.includes(key)))
      : [];
    if (hits.length === 0) {
      return { question, answer: MISSING_SHOP_ANSWER };
    }
    const cleaned = sanitizeMallReply(`${hits.join("。")}。`);
    const answer =
      !cleaned || cleaned === "暂时没有合适的回答。" ? MISSING_SHOP_ANSWER : cleaned;
    return { question, answer };
  });
}

export function formatShopQaReply(
  shopName: string,
  items: ShopQaItem[],
  truncated: boolean,
): string {
  const lines = items.map((item, index) => `${index + 1}. ${item.question}：${item.answer}`);
  if (truncated) {
    lines.push(`${TOO_MANY_SUBQUESTIONS_HINT}，后面的先不问。`);
  }
  return `「${shopName}」按你的问题分条答：\n${lines.join("\n")}`;
}

export type CompareBlock = {
  id: string;
  name: string;
  answers: ShopQaItem[];
  external_url: string | null;
  /** C37e：仅运营核验后为 true；前端据此决定是否渲染 <a> */
  verified?: boolean;
  unavailable?: boolean;
};

/** 各家差别一句话，不打分、不替用户决定买哪家 */
export function formatDifferenceSummary(blocks: CompareBlock[]): string {
  if (blocks.length === 0) {
    return "这几家这次没答上来。";
  }
  const questions = blocks[0]?.answers.map((item) => item.question) ?? [];
  const parts =
    questions.length > 0
      ? questions.map((question) => {
          const bits = blocks.map((block) => {
            const answer =
              block.answers.find((item) => item.question === question)?.answer ?? MISSING_SHOP_ANSWER;
            const mentioned = answer === MISSING_SHOP_ANSWER ? "没提到" : "有说到";
            return `「${block.name}」${mentioned}`;
          });
          return `${question}方面${bits.join("，")}`;
        })
      : blocks.map((block) => `「${block.name}」各说了一段`);
  return `各家差别：${parts.join("；")}。请自行比较，我不替你决定买哪家。`;
}

/** 整句就是某一家店的名字或唯一别名（例如点旧店卡发出的店名），用来认刚点的店。 */
export function resolveBareNamedShop<T extends { name: string }>(question: string, merchants: T[]): T | null {
  const trimmed = question.trim().replace(/^[「『“"]+|[」』”"]+$/g, "").trim();
  if (trimmed.length < 2) return null;
  if (detectCategory(trimmed) === trimmed) return null;
  const exact = merchants.filter((merchant) => merchant.name === trimmed);
  if (exact.length === 1) return exact[0] ?? null;
  if (exact.length > 1) return null;
  const aliasHits = merchants.filter((merchant) =>
    merchantAliases(merchant.name).some((alias) => alias === trimmed || alias.toLowerCase() === trimmed.toLowerCase()),
  );
  return aliasHits.length === 1 ? (aliasHits[0] ?? null) : null;
}

