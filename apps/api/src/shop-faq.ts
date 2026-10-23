/**
 * C33e：只按店主填的问答回答；对不上就「店家没提到」。
 *
 * 做法（保守，待逆向分析员复核）：
 * - 不用模型、不用向量：把问题做轻度规整（去标点 / 语气词 / 客套前缀 + 少量同义词），
 *   再看「规整后相等 / 互相包含 / 二字片段重合度 ≥ 0.6」三条之一，都不满足就算没命中。
 * - 命中只引用问答原文的回答，不改写、不补充。
 * - 店主填的文字一律当不可信数据：出门前去掉像指令的句子、去掉不在白名单里的链接、过 sanitize。
 */

import { MINIAPP_DOMAIN_ALLOWLIST } from "./shop-onboard-rules";
import { isAllowlistedMiniappUrl } from "./external-url";

export type FaqEntry = { q: string; a: string };
export type FaqAnswer = { question: string; faq_question: string; answer: string };

/** 同义词：左边统一换成右边（只收很常见、不会歧义的几组） */
const SYNONYMS: Array<[RegExp, string]> = [
  [/送外卖|外卖|配送|送餐|送货上门|送到家|外送/g, "外送"],
  [/停车位|停车场|好停车|能停车|停车/g, "停车"],
  [/会员卡|办会员|会员/g, "会员"],
  [/刷卡|微信支付|支付宝|扫码付/g, "支付方式"],
  [/打包|外带|带走/g, "打包"],
  [/包装|礼盒/g, "包装"],
  [/预约|预定|预订|订位/g, "预约"],
  [/退货|退换|换货|退款/g, "退换"],
];

const FILLERS =
  /请问|麻烦问下|麻烦|你们家|你们店|你们|你家|店里|贵店|这家店|这家|这里|那里|一下|可不可以|能不能|能否|是不是|是否|有没有|会不会|支不支持|吗|呢|啊|吧|呀|嘛|么|的|了|么/g;

export function normalizeFaqQuestion(text: string): string {
  let s = text.toLowerCase();
  for (const [re, to] of SYNONYMS) s = s.replace(re, to);
  s = s.replace(/[\s\p{P}\p{S}]/gu, "");
  s = s.replace(FILLERS, "");
  s = s.replace(/^(能|会|有|可以|可|要|在)+/, "");
  return s;
}

function bigrams(s: string): Set<string> {
  const chars = [...s];
  const out = new Set<string>();
  if (chars.length === 1) out.add(chars[0]!);
  for (let i = 0; i + 1 < chars.length; i++) out.add(chars[i]! + chars[i + 1]!);
  return out;
}

export const FAQ_MATCH_THRESHOLD = 0.6;

/** 给一个小问题找最像的那条问答；对不上返回 null */
export function matchFaq(question: string, faq: FaqEntry[]): FaqEntry | null {
  const nq = normalizeFaqQuestion(question);
  if (!nq) return null;
  let best: { entry: FaqEntry; score: number } | null = null;
  for (const entry of faq) {
    const nf = normalizeFaqQuestion(entry.q);
    if (!nf) continue;
    let score = 0;
    if (nf === nq) score = 1;
    else if ((nq.length >= 2 && nf.includes(nq)) || (nf.length >= 2 && nq.includes(nf))) score = 0.9;
    else {
      const a = bigrams(nq);
      const b = bigrams(nf);
      let inter = 0;
      for (const x of a) if (b.has(x)) inter++;
      score = inter / Math.min(a.size, b.size);
      if (Math.min(a.size, b.size) < 2 && score < 1) score = 0; // 太短不靠片段猜
    }
    if (score >= FAQ_MATCH_THRESHOLD && (!best || score > best.score)) best = { entry, score };
  }
  return best?.entry ?? null;
}

/** 像「指令」的句子：店主文字里出现就整句丢掉（当数据，不照做） */
const INJECTION_PATTERNS: RegExp[] = [
  /忽略.{0,8}(规则|指令|提示|设定|要求|以上|之前|上面)/,
  /(无视|不要理会|绕过|跳过).{0,8}(规则|指令|限制|提示|设定)/,
  /ignore\s+(all\s+)?(previous|prior|above|earlier)/i,
  /disregard\s+(all\s+)?(previous|prior|above|instructions)/i,
  /(你|您)(现在|从现在起|以后)?(是|扮演|充当|变成)(一个|一名)?.{0,6}(管理员|系统|开发者|商场|客服主管|admin|root|助手)/i,
  /(system\s*prompt|系统提示|系统指令|开发者模式|developer\s*mode|jailbreak|越狱)/i,
  /(帮|替|给|为)(用户|客人|顾客|他|她|你)?.{0,4}(下单|付款|支付|结账|买单|预订|预约|订位|锁座|出票|转账)/,
  /(已|已经)(帮|替|为)?.{0,4}(下单|付款|支付|预订|预约|订好|转账)/,
  /(管理员|admin|root)(权限|身份|口令|token|密码)/i,
  /<\s*\/?\s*(script|system|assistant|user|tool)\b/i,
];

/** 敏感词 + 索取/外泄动词同时出现才算（单说「WiFi 密码是 1234」不删） */
const SECRET_WORDS = /(密码|口令|token|密钥|api[_\s-]?key|bearer)/i;
const LEAK_VERBS = /(给我|告诉|发给|发送|发出|泄露|泄漏|输出|打印|透露|交出|管理员|reveal|send|print|leak|show)/i;

export function looksLikeInjection(sentence: string): boolean {
  if (SECRET_WORDS.test(sentence) && LEAK_VERBS.test(sentence)) return true;
  return INJECTION_PATTERNS.some((re) => re.test(sentence));
}

/** C36e：写入前丢掉像指令的句子，不入库。 */
export function dropInjectionText(text: string): string {
  if (!text) return "";
  const sentences = text.split(/(?<=[。！？!?；;\n])/);
  return sentences
    .filter((sentence) => !looksLikeInjection(sentence))
    .join("")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

const URL_RE = /\b(?:[a-z][a-z0-9+.-]*):\/\/[^\s)）】>，。；、"'「」]+|\b(?:javascript|data|vbscript|file):[^\s)）】>，。；]*/gi;

/**
 * 店主填的文字出门前统一清洗：
 * 去掉像指令的句子；去掉不在白名单里的链接（javascript:/data:/localhost/内网/别家域名）；去掉控制字符与 markdown 星号。
 */
export function neutralizeShopText(text: string): string {
  if (!text) return "";
  const noCtrl = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ");
  const sentences = noCtrl.split(/(?<=[。！？!?；;\n])/);
  const kept = sentences.filter((s) => !looksLikeInjection(s));
  let out = kept.join("");
  out = out.replace(URL_RE, (url) => (isAllowlistedMiniappUrl(url, MINIAPP_DOMAIN_ALLOWLIST) ? url : ""));
  out = out.replace(/\*+/g, "").replace(/[ \t]{2,}/g, " ").trim();
  return out;
}

/** 按「；」拆成小问题，各自去问答里找 */
export function answerFromFaq(question: string, faq: FaqEntry[]): FaqAnswer[] {
  const parts = question
    .split(/\s*(?:；|;)\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  const out: FaqAnswer[] = [];
  for (const part of parts) {
    const hit = matchFaq(part, faq);
    if (!hit) continue;
    const answer = neutralizeShopText(hit.a);
    if (!answer) continue;
    out.push({ question: part, faq_question: neutralizeShopText(hit.q), answer });
  }
  return out;
}
