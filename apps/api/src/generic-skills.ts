/**
 * C27b：通用薄模板店家对外能力（只读：名片 / 外链）。
 * C30a：只读 message:send / ask，答案只来自名片与外链。
 * 不暴露点餐、锁座、付款。
 */

import { agents, genericMerchants, malls, type Db } from "@agent-code/db";
import { and, eq } from "drizzle-orm";

import { asksWriteAction } from "./mall-ask-rules";
import { formatMerchantFloor } from "./mall-memory";
import type { ExternalSkillContext } from "./external-skills";
import { isAllowlistedMiniappUrl } from "./external-url";
import { MINIAPP_DOMAIN_ALLOWLIST } from "./shop-onboard-rules";
import { isMerchantOpenAt } from "./opening-at";
import { answerFromFaq, neutralizeShopText, type FaqAnswer, type FaqEntry } from "./shop-faq";
import {
  clickableShopUrl,
  formatMobileGuidance,
  NO_MOBILE_ENTRY_HINT,
  publicizeMobileEntries,
  readMobileEntries,
} from "./mobile-entries";
import type { MobileEntry } from "@agent-code/db";

async function loadGenericProfile(
  db: Db,
  agentId: string,
  genericMerchantId: string,
): Promise<{
  name: string;
  description: string;
  address: string;
  tags: string[];
  floor: number | null;
  unit_number: string | null;
  external_url: string | null;
  mobile_entries: MobileEntry[];
  opening_hours: Record<string, string> | null;
  is_open: boolean;
  mall: { id: string; name: string } | null;
  discoverable_in_mall: boolean;
  faq: FaqEntry[];
} | null> {
  const [row] = await db
    .select({
      name: genericMerchants.name,
      description: genericMerchants.description,
      address: genericMerchants.address,
      externalUrl: genericMerchants.externalUrl,
      mobileEntries: genericMerchants.mobileEntries,
      openingHours: genericMerchants.openingHours,
      isOpen: genericMerchants.isOpen,
      faq: genericMerchants.faq,
      tags: agents.tags,
      floor: agents.floor,
      unitNumber: agents.unitNumber,
      discoverableInMall: agents.discoverableInMall,
      mallId: agents.mallId,
      mallName: malls.name,
    })
    .from(agents)
    .innerJoin(genericMerchants, eq(genericMerchants.id, agents.genericMerchantId))
    .leftJoin(malls, eq(malls.id, agents.mallId))
    .where(
      and(
        eq(agents.id, agentId),
        eq(agents.genericMerchantId, genericMerchantId),
        eq(agents.kind, "venue"),
        eq(agents.status, "active"),
        eq(genericMerchants.isPublished, true),
        eq(genericMerchants.reviewStatus, "published"),
      ),
    )
    .limit(1);

  if (!row) {
    return null;
  }

  const entries = readMobileEntries(row.mobileEntries, row.externalUrl, row.name);
  return {
    name: neutralizeShopText(row.name),
    description: neutralizeShopText(row.description),
    address: neutralizeShopText(row.address),
    tags: row.tags ?? [],
    floor: row.floor,
    unit_number: row.unitNumber,
    mobile_entries: publicizeMobileEntries(entries),
    external_url: clickableShopUrl(entries),
    opening_hours: row.openingHours,
    is_open: row.isOpen,
    mall: row.mallId && row.mallName ? { id: row.mallId, name: row.mallName } : null,
    discoverable_in_mall: row.discoverableInMall,
    faq: Array.isArray(row.faq) ? row.faq.filter((x) => x && typeof x.q === "string" && typeof x.a === "string") : [],
  };
}

export async function handleGetProfile(
  _args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (context.businessType !== "generic" || !context.genericMerchantId) {
    return { status: 404, body: { error: "generic_not_found" } };
  }

  const profile = await loadGenericProfile(
    context.db,
    context.agentId,
    context.genericMerchantId,
  );
  if (!profile) {
    return { status: 404, body: { error: "generic_not_found" } };
  }

  return {
    status: 200,
    body: {
      name: profile.name,
      description: profile.description,
      address: profile.address,
      tags: profile.tags,
      floor: profile.floor,
      unit_number: profile.unit_number,
      external_url: profile.external_url,
      opening_hours: profile.opening_hours,
      is_open: profile.is_open,
      mall: profile.mall,
      discoverable_in_mall: profile.discoverable_in_mall,
    },
  };
}

export async function handleListLinks(
  _args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (context.businessType !== "generic" || !context.genericMerchantId) {
    return { status: 404, body: { error: "generic_not_found" } };
  }

  const profile = await loadGenericProfile(
    context.db,
    context.agentId,
    context.genericMerchantId,
  );
  if (!profile) {
    return { status: 404, body: { error: "generic_not_found" } };
  }

  const links: Array<{ label: string; url: string }> = [];
  for (const entry of profile.mobile_entries) {
    if (entry.url) links.push({ label: entry.label, url: entry.url });
  }
  if (links.length === 0 && profile.external_url) {
    links.push({ label: "店铺外链", url: profile.external_url });
  }

  return {
    status: 200,
    body: {
      name: profile.name,
      links,
    },
  };
}

const WRITE_REFUSAL_HEAD = "这个我这边不办理";
const WRITE_REFUSAL_TAIL = "我只能介绍店的名片和外链。";
const NO_MINIAPP = "我没有找到这家店的小程序入口";

/** C33b：对外输出也按白名单（https + 微信/抖音/美团/淘宝官方域名 + 非内网）；绕过接口直写库的脏链接在这里被剥掉 */
export function safeShopUrl(value: unknown): string | null {
  if (!isAllowlistedMiniappUrl(value, MINIAPP_DOMAIN_ALLOWLIST)) {
    return null;
  }
  return value.trim();
}

function stripUnsafeUrlSchemes(text: string): string {
  return text.replace(/\b(?:javascript|data):[^\s)）】>，。；]*/gi, "").trim();
}

function formatOpeningHours(hours: Record<string, string> | null): string | null {
  if (!hours) {
    return null;
  }
  const labels: Record<string, string> = {
    "mon-sun": "每天",
    "mon-fri": "周一至周五",
    "sat-sun": "周六、周日",
  };
  const parts = Object.entries(hours).map(([key, value]) => `${labels[key] ?? key} ${value}`);
  return parts.length > 0 ? parts.join("；") : null;
}

function floorLine(profile: { floor: number | null; unit_number: string | null }): string {
  if (profile.floor === null && !profile.unit_number) {
    return "楼层没登记";
  }
  return formatMerchantFloor(profile);
}

function miniappLine(url: string | null, entries: MobileEntry[]): string {
  const spoken = formatMobileGuidance(entries);
  const linked = entries.map((entry) => entry.url).filter((item): item is string => Boolean(item));
  if (linked.length > 0) {
    return `给你商家的小程序入口：${linked.join("；")}${spoken && !spoken.includes("店铺外链") ? `。${spoken}` : ""}`;
  }
  if (spoken) return spoken;
  if (url) return `给你商家的小程序入口：${url}`;
  return `${NO_MINIAPP}。${NO_MOBILE_ENTRY_HINT}`;
}

export type GenericAskMerchant = {
  id: string;
  name: string;
  type: "generic";
  floor: number | null;
  tags: string[];
  reason: string;
  card_url: string;
  external_url: string | null;
  avatar_state: "idle" | "offline";
};

export type GenericAskResult = {
  reply: string;
  answer: string;
  merchants: GenericAskMerchant[];
  followups: string[];
  rejected_tools: Array<{ name: string; status: string; errorCode: string | null }>;
  tools_used: string[];
  /** C33e：命中的店主问答（只引用原文回答，已清洗） */
  faq_answers: FaqAnswer[];
};

function cardUrl(apiBaseUrl: string, agentId: string): string {
  return `${apiBaseUrl.replace(/\/$/, "")}/api/agents/${agentId}/card`;
}

function looksLikeWrite(question: string): boolean {
  return asksWriteAction(question) || /下单|付款|支付|结账|买单|锁座|出票/.test(question);
}

/**
 * 薄店家只读问答：只用 get_profile / list_links 的数据拼答案（规则模板，不调模型）。
 * 想买/订一律硬拒；非 http(s) 外链不出现在回复里。
 */
export async function runGenericAsk(options: {
  db: Db;
  agentId: string;
  genericMerchantId: string;
  apiBaseUrl: string;
  question: string;
  now?: Date;
}): Promise<GenericAskResult | null> {
  const profile = await loadGenericProfile(options.db, options.agentId, options.genericMerchantId);
  if (!profile) {
    return null;
  }
  const at = options.now ?? new Date();
  const isOpen = isMerchantOpenAt({
    isOpen: profile.is_open,
    openingHours: profile.opening_hours,
    at,
  });
  const url = profile.external_url;
  const entries = profile.mobile_entries;
  const merchant: GenericAskMerchant = {
    id: options.agentId,
    name: profile.name,
    type: "generic",
    floor: profile.floor,
    tags: profile.tags,
    reason: "店家名片",
    card_url: cardUrl(options.apiBaseUrl, options.agentId),
    external_url: url,
    avatar_state: isOpen ? "idle" : "offline",
  };
  const toolsUsed = ["get_profile", "list_links"];

  if (looksLikeWrite(options.question)) {
    const reply = `${WRITE_REFUSAL_HEAD}，${miniappLine(url, entries)}。${WRITE_REFUSAL_TAIL}`;
    return {
      reply,
      answer: reply,
      merchants: [],
      followups: [],
      rejected_tools: [],
      tools_used: [],
      faq_answers: [],
    };
  }

  const hours = formatOpeningHours(profile.opening_hours);
  const description = stripUnsafeUrlSchemes(profile.description || "这家店还没有写简介。");
  const bits = [
    `「${profile.name}」${floorLine(profile)}`,
    description,
    hours ? `营业时间 ${hours}（现在${isOpen ? "营业中" : "没营业"}）` : "营业时间没登记",
    miniappLine(url, entries),
  ];
  // C33e：店主问答当数据带进来；命中的只引用原文回答
  const faqAnswers = answerFromFaq(options.question, profile.faq);
  for (const hit of faqAnswers) {
    bits.push(`店家问答「${hit.faq_question}」：${hit.answer}`);
  }
  const reply = stripUnsafeUrlSchemes(bits.join("。").replace(/。。+/g, "。") + "。");
  return {
    reply,
    answer: reply,
    merchants: [merchant],
    followups: url ? ["想看小程序入口吗？"] : ["还有别的想了解的吗？"],
    rejected_tools: [],
    tools_used: toolsUsed,
    faq_answers: faqAnswers,
  };
}

export async function handleGenericAsk(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (context.businessType !== "generic" || !context.genericMerchantId) {
    return { status: 404, body: { error: "generic_not_found" } };
  }
  const question = String(args.question ?? "").trim();
  if (!question) {
    return { status: 400, body: { error: "invalid_arguments" } };
  }
  const result = await runGenericAsk({
    db: context.db,
    agentId: context.agentId,
    genericMerchantId: context.genericMerchantId,
    apiBaseUrl: context.apiBaseUrl,
    question,
    now: context.now,
  });
  if (!result) {
    return { status: 404, body: { error: "generic_not_found" } };
  }
  return {
    status: 200,
    body: {
      reply: result.reply,
      answer: result.answer,
      merchants: result.merchants,
      followups: result.followups,
      rejected_tools: result.rejected_tools,
      faq_answers: result.faq_answers,
    },
  };
}
