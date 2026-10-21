/**
 * C32a：点名一家薄店（店名 / 唯一品类），不走对比。
 * 多家同名不乱选；「有没有服装和首饰店」这类只问有没有的句子不进对比。
 */

import { asksExistenceOnly, detectCategory } from "./mall-memory";
import { baseName, findNamedMerchants } from "./mall-ask-rules";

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
  if (category && new RegExp(`${category}店`).test(question)) {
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

function keywordsOf(question: string): string[] {
  const extra: string[] = [];
  if (/(简介|介绍|什么样)/.test(question)) extra.push("简介", "名片", "演示用");
  if (/(小程序|外链|入口|官网)/.test(question)) extra.push("小程序", "外链", "入口");
  if (/(营业|几点|关门|开门)/.test(question)) extra.push("营业", "时间");
  if (/(楼|层|铺位)/.test(question)) extra.push("楼", "铺位");
  if (/(价格|多少钱|一档|区间)/.test(question)) extra.push("价格", "元", "块");
  if (/(刻字)/.test(question)) extra.push("刻字");
  const chars = question.replace(
    /[的了吗呢啊吧？?，,、。！!\s有没有能不能可以会在]/g,
    " ",
  );
  const words = chars
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2);
  return [...new Set([...extra, ...words])];
}

/** 店家原文里对得上的句子；对不上写「店家没提到」，不编 */
export function answerSubQuestions(questions: string[], shopReply: string): ShopQaItem[] {
  const sentences = sentencesOf(shopReply);
  return questions.map((question) => {
    const keys = keywordsOf(question);
    const hits = sentences.filter((sentence) => keys.some((key) => sentence.includes(key)));
    const answer = hits.length > 0 ? `${hits.join("。")}。` : MISSING_SHOP_ANSWER;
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
