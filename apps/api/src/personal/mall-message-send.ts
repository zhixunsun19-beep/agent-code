/**
 * C29a：3002 问商场的同源 BFF —— 服务端转发到商场 `message:send`。
 * 不直接调用 runMallAsk；凭证、限流、外部调用日志都走 C28c。
 * 浏览器不直打 4000，避免暴露 PERSONAL_CLIENT_TOKEN。
 */

import { createHash, randomUUID } from "node:crypto";

import { isValidSessionId } from "../mall-memory";
import { SEED_MALL_AGENT_ID as FALLBACK_SEED_MALL_AGENT_ID } from "../active-mall";

/** @deprecated 运行时从 Card / GET /api/mall/active 读；仅兼容旧测例 */
export const SEED_MALL_AGENT_ID = FALLBACK_SEED_MALL_AGENT_ID;

export const PERSONAL_MALL_ASK_VIA = "message:send";

export type MallMessagePart = {
  text?: string;
  data?: Record<string, unknown>;
  mediaType?: string;
};

export type FlattenedMallMessage = {
  reply: string;
  answer: string;
  merchants: unknown[];
  followups: string[];
  rejected_tools: unknown[];
  needs_clarification?: boolean;
  resolved_merchant?: { id: string; name: string };
  asked_shop?: { id: string; name: string };
  asked_shops?: Array<{ id: string; name: string }>;
  shop_qa?: Array<{ question: string; answer: string }>;
  truncated_questions?: boolean;
  compare_blocks?: Array<{
    id: string;
    name: string;
    answers: Array<{ question: string; answer: string }>;
    external_url: string | null;
  }>;
  difference_summary?: string;
  contextId: string | null;
  message: {
    messageId?: string;
    contextId?: string;
    role?: string;
    parts?: MallMessagePart[];
  } | null;
};

/** 从商场 Card 读提问入口里的商场 Agent id */
export function parseMallAgentIdFromCard(card: unknown): string | null {
  if (!card || typeof card !== "object") return null;
  const c = card as {
    message_send_url?: unknown;
    supportedInterfaces?: Array<{ url?: unknown }>;
  };
  const sendUrl = typeof c.message_send_url === "string" ? c.message_send_url : "";
  const fromSend = sendUrl.match(/\/api\/agents\/([0-9a-fA-F-]{36})\/message:send/);
  if (fromSend?.[1]) return fromSend[1];
  const base = typeof c.supportedInterfaces?.[0]?.url === "string" ? c.supportedInterfaces[0].url : "";
  const fromBase = base.match(/\/api\/agents\/([0-9a-fA-F-]{36})\/?$/);
  return fromBase?.[1] ?? null;
}

/**
 * 3002 共用一张服务端凭证：把访问者 IP 编进转发给 message:send 的 contextId，
 * 避免猜到别人的 session_id 就能读上下文。前端仍用自己的 session_id（8–64 位同一套规则）。
 */
export function visitorScopedContextId(ip: string, sessionId: string | undefined): string {
  const visitor = createHash("sha256").update(`personal-mall-ask:${ip}`).digest("hex").slice(0, 8);
  if (sessionId && isValidSessionId(sessionId)) {
    const combined = `${visitor}_${sessionId}`;
    if (combined.length <= 64 && isValidSessionId(combined)) return combined;
    return createHash("sha256").update(combined).digest("hex").slice(0, 32);
  }
  const fresh = randomUUID().replace(/-/g, "").slice(0, 16);
  return `${visitor}_${fresh}`;
}

export function flattenMallMessageSend(body: unknown): FlattenedMallMessage {
  const message = (body as { message?: FlattenedMallMessage["message"] } | null)?.message ?? null;
  const parts = Array.isArray(message?.parts) ? message.parts : [];
  const text = parts.find((p) => typeof p.text === "string")?.text ?? "";
  const data = (parts.find((p) => p.data && typeof p.data === "object")?.data ?? {}) as {
    merchants?: unknown;
    followups?: unknown;
    rejected_tools?: unknown;
    needs_clarification?: unknown;
    resolved_merchant?: { id?: unknown; name?: unknown };
    asked_shop?: { id?: unknown; name?: unknown };
    asked_shops?: unknown;
    shop_qa?: unknown;
    truncated_questions?: unknown;
    compare_blocks?: unknown;
    difference_summary?: unknown;
  };
  const resolved =
    data.resolved_merchant &&
    typeof data.resolved_merchant.id === "string" &&
    typeof data.resolved_merchant.name === "string"
      ? { id: data.resolved_merchant.id, name: data.resolved_merchant.name }
      : undefined;
  const askedShop =
    data.asked_shop && typeof data.asked_shop.id === "string" && typeof data.asked_shop.name === "string"
      ? { id: data.asked_shop.id, name: data.asked_shop.name }
      : undefined;
  const askedShops = Array.isArray(data.asked_shops)
    ? data.asked_shops
        .filter(
          (item): item is { id: string; name: string } =>
            Boolean(item) &&
            typeof item === "object" &&
            typeof (item as { id?: unknown }).id === "string" &&
            typeof (item as { name?: unknown }).name === "string",
        )
        .map((item) => ({ id: item.id, name: item.name }))
    : askedShop
      ? [askedShop]
      : undefined;
  const shopQa = Array.isArray(data.shop_qa)
    ? data.shop_qa
        .filter(
          (item): item is { question: string; answer: string } =>
            Boolean(item) &&
            typeof item === "object" &&
            typeof (item as { question?: unknown }).question === "string" &&
            typeof (item as { answer?: unknown }).answer === "string",
        )
        .map((item) => ({ question: item.question, answer: item.answer }))
    : undefined;
  return {
    reply: text,
    answer: text,
    merchants: Array.isArray(data.merchants) ? data.merchants : [],
    followups: Array.isArray(data.followups) ? data.followups : [],
    rejected_tools: Array.isArray(data.rejected_tools) ? data.rejected_tools : [],
    ...(data.needs_clarification === true ? { needs_clarification: true as const } : {}),
    ...(resolved ? { resolved_merchant: resolved } : {}),
    ...(askedShop ? { asked_shop: askedShop } : {}),
    ...(askedShops && askedShops.length > 0 ? { asked_shops: askedShops } : {}),
    ...(shopQa && shopQa.length > 0 ? { shop_qa: shopQa } : {}),
    ...(data.truncated_questions === true ? { truncated_questions: true as const } : {}),
    ...(Array.isArray(data.compare_blocks)
      ? {
          compare_blocks: data.compare_blocks
            .filter(
              (item): item is {
                id: string;
                name: string;
                answers: Array<{ question: string; answer: string }>;
                external_url: string | null;
                verified?: boolean;
              } =>
                Boolean(item) &&
                typeof item === "object" &&
                typeof (item as { id?: unknown }).id === "string" &&
                typeof (item as { name?: unknown }).name === "string",
            )
            .map((item) => ({
              ...item,
              verified: item.verified === true,
              external_url: item.verified === true ? item.external_url : null,
            })),
        }
      : {}),
    ...(typeof data.difference_summary === "string"
      ? { difference_summary: data.difference_summary }
      : {}),
    contextId: typeof message?.contextId === "string" ? message.contextId : null,
    message,
  };
}

export function buildMessageSendPayload(question: string, contextId: string): {
  message: {
    messageId: string;
    role: "ROLE_USER";
    contextId: string;
    parts: Array<{ text: string }>;
  };
} {
  return {
    message: {
      messageId: `personal-${randomUUID()}`,
      role: "ROLE_USER",
      contextId,
      parts: [{ text: question }],
    },
  };
}
