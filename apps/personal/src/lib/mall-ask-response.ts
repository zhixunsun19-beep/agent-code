/**
 * C29d：解析商场 message:send / mall-ask BFF 的 parts，只展示真外链。
 */

export type MallMerchantView = {
  id: string;
  name: string;
  type: string;
  floor: number | null;
  tags: string[];
  reason: string;
  card_url: string;
  external_url: string | null;
  mobile_entries: MobileEntryView[];
  avatar_state: "idle" | "thinking" | "speaking" | "offline";
};

export type ShopQaView = { question: string; answer: string };

export type CompareBlockView = {
  id: string;
  name: string;
  answers: ShopQaView[];
  external_url: string | null;
  verified: boolean;
};

export type ParsedMallAsk = {
  reply: string;
  merchants: MallMerchantView[];
  followups: string[];
  /** C30d：本轮商场问过哪家薄店 */
  asked_shop: { id: string; name: string } | null;
  /** C31d：本轮问过的薄店（对比可多家） */
  asked_shops: Array<{ id: string; name: string }>;
  /** C32d：点名一家时的分条问答 */
  shop_qa: ShopQaView[];
  truncated_questions: boolean;
  /** C32f：对比分块 */
  compare_blocks: CompareBlockView[];
  difference_summary: string | null;
};

export function shopAskedHint(
  shop: { name: string } | Array<{ name: string }> | null | undefined,
): string | null {
  const list = Array.isArray(shop) ? shop : shop ? [shop] : [];
  const names = list.map((item) => item.name.trim()).filter((name) => name.length > 0);
  if (names.length === 0) return null;
  return `商场已向${names.map((name) => `「${name}」`).join("")}询问`;
}

import { isAllowlistedShopUrl } from "./shop-url";

export const UNVERIFIED_PURCHASE_HINT = "暂无已核验的官方购买入口";
export const OFFICIAL_CHANNEL_HINT = "请到店家官方渠道";
export const MINIAPP_BUTTON_LABEL = "去商家小程序看看";

export type MobileEntryView = {
  platform: string;
  label: string;
  search_hint: string;
  url: string | null;
  verified: boolean;
};

/** 只留白名单 https。javascript:、别的网站、http 都不做成链接。 */
export function safeExternalUrl(value: unknown): string | null {
  return isAllowlistedShopUrl(value) ? value.trim() : null;
}

/** C37e：对比块可点链接必须运营已核验 + 白名单。 */
export function clickableCompareBlockUrl(block: {
  external_url: string | null;
  verified?: boolean;
}): string | null {
  if (block.verified !== true) return null;
  return safeExternalUrl(block.external_url);
}

export function readMobileEntryViews(value: unknown): MobileEntryView[] {
  if (!Array.isArray(value)) return [];
  const out: MobileEntryView[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const label = typeof row.label === "string" ? row.label.trim() : "";
    const hint = typeof row.search_hint === "string" ? row.search_hint.trim() : "";
    const platform = typeof row.platform === "string" ? row.platform : "";
    if (!label && !hint) continue;
    const verified = row.verified === true;
    out.push({
      platform,
      label: label || hint,
      search_hint: hint,
      url: verified ? safeExternalUrl(row.url) : null,
      verified,
    });
  }
  return out;
}

export function missingVerifiedEntryHint(externalUrl: string | null): string | null {
  return externalUrl ? null : UNVERIFIED_PURCHASE_HINT;
}

function asMerchant(raw: unknown): MallMerchantView | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  if (typeof m.id !== "string" || typeof m.name !== "string") return null;
  return {
    id: m.id,
    name: m.name,
    type: typeof m.type === "string" ? m.type : "generic",
    floor: typeof m.floor === "number" ? m.floor : null,
    tags: Array.isArray(m.tags) ? m.tags.filter((t): t is string => typeof t === "string") : [],
    reason: typeof m.reason === "string" ? m.reason : "",
    card_url: typeof m.card_url === "string" ? m.card_url : "",
    external_url: safeExternalUrl(m.external_url),
    mobile_entries: readMobileEntryViews(m.mobile_entries),
    avatar_state:
      m.avatar_state === "thinking" || m.avatar_state === "speaking" || m.avatar_state === "offline"
        ? m.avatar_state
        : "idle",
  };
}

export function parseMallAskResponse(body: unknown): ParsedMallAsk {
  const raw = (body ?? {}) as {
    message?: {
      parts?: Array<{
        text?: unknown;
        data?: {
          merchants?: unknown;
          followups?: unknown;
          asked_shop?: unknown;
          asked_shops?: unknown;
          shop_qa?: unknown;
          truncated_questions?: unknown;
          compare_blocks?: unknown;
          difference_summary?: unknown;
        };
      }>;
    };
    reply?: unknown;
    merchants?: unknown;
    followups?: unknown;
    asked_shop?: unknown;
    asked_shops?: unknown;
    shop_qa?: unknown;
    truncated_questions?: unknown;
    compare_blocks?: unknown;
    difference_summary?: unknown;
  };
  const parts = raw.message?.parts;
  const fromPartsText = Array.isArray(parts)
    ? parts.find((p) => typeof p.text === "string")?.text
    : undefined;
  const fromPartsData = Array.isArray(parts) ? parts.find((p) => p.data)?.data : undefined;
  const reply =
    typeof fromPartsText === "string"
      ? fromPartsText
      : typeof raw.reply === "string"
        ? raw.reply
        : "";
  const merchantRaw = fromPartsData?.merchants ?? raw.merchants;
  const followRaw = fromPartsData?.followups ?? raw.followups;
  const merchants = Array.isArray(merchantRaw)
    ? merchantRaw.map(asMerchant).filter((m): m is MallMerchantView => m !== null)
    : [];
  const askedRaw = fromPartsData?.asked_shop ?? raw.asked_shop;
  const asked_shop =
    askedRaw &&
    typeof askedRaw === "object" &&
    typeof (askedRaw as { id?: unknown }).id === "string" &&
    typeof (askedRaw as { name?: unknown }).name === "string"
      ? { id: (askedRaw as { id: string }).id, name: (askedRaw as { name: string }).name }
      : null;
  const shopsRaw = fromPartsData?.asked_shops ?? raw.asked_shops;
  const asked_shops = Array.isArray(shopsRaw)
    ? shopsRaw
        .filter(
          (item): item is { id: string; name: string } =>
            Boolean(item) &&
            typeof item === "object" &&
            typeof (item as { id?: unknown }).id === "string" &&
            typeof (item as { name?: unknown }).name === "string",
        )
        .map((item) => ({ id: item.id, name: item.name }))
    : asked_shop
      ? [asked_shop]
      : [];
  const qaRaw = fromPartsData?.shop_qa ?? raw.shop_qa;
  const shop_qa = Array.isArray(qaRaw)
    ? qaRaw
        .filter(
          (item): item is { question: string; answer: string } =>
            Boolean(item) &&
            typeof item === "object" &&
            typeof (item as { question?: unknown }).question === "string" &&
            typeof (item as { answer?: unknown }).answer === "string",
        )
        .map((item) => ({ question: item.question, answer: item.answer }))
    : [];
  return {
    reply,
    merchants,
    followups: Array.isArray(followRaw)
      ? followRaw.filter((f): f is string => typeof f === "string")
      : [],
    asked_shop,
    asked_shops,
    shop_qa,
    truncated_questions: fromPartsData?.truncated_questions === true || raw.truncated_questions === true,
    compare_blocks: parseCompareBlocks(fromPartsData?.compare_blocks ?? raw.compare_blocks),
    difference_summary:
      typeof fromPartsData?.difference_summary === "string"
        ? fromPartsData.difference_summary
        : typeof raw.difference_summary === "string"
          ? raw.difference_summary
          : null,
  };
}

function parseCompareBlocks(raw: unknown): CompareBlockView[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is Record<string, unknown> => Boolean(item) && typeof item === "object",
    )
    .filter((item) => typeof item.id === "string" && typeof item.name === "string")
    .map((item) => ({
      id: item.id as string,
      name: item.name as string,
      answers: Array.isArray(item.answers)
        ? item.answers
            .filter(
              (row): row is { question: string; answer: string } =>
                Boolean(row) &&
                typeof row === "object" &&
                typeof (row as { question?: unknown }).question === "string" &&
                typeof (row as { answer?: unknown }).answer === "string",
            )
            .map((row) => ({ question: row.question, answer: row.answer }))
        : [],
      verified: item.verified === true,
      external_url: item.verified === true ? safeExternalUrl(item.external_url) : null,
    }));
}
