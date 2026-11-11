import { isAllowedExternalUrl } from "./external-url";
import { isTrustedLogoUrl, parseFollowups, type ShopCardMerchant } from "./shop-card";

export const GUIDE_SESSION_KEY = "mall-guide-session-id";
export const GUIDE_HISTORY_KEY = "mall-guide-history";
export const GUIDE_UNFINISHED_KEY = "mall-guide-unfinished";
export const UNFINISHED_PROMPT = "上一轮可能没说完，要不要再问一次";
export const BACK_TO_BOTTOM = "回到底部";

export type StorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export type StoredTurn = {
  role: "user" | "assistant";
  content: string;
  merchants?: ShopCardMerchant[];
  followups?: string[];
};

export function isGuideSessionId(value: string): boolean {
  return /^[A-Za-z0-9_-]{8,64}$/.test(value);
}

export function loadGuideSessionId(storage: StorageLike, createId: () => string): string {
  try {
    const existing = storage.getItem(GUIDE_SESSION_KEY);
    if (existing && isGuideSessionId(existing)) return existing;
    const fresh = createId();
    storage.setItem(GUIDE_SESSION_KEY, fresh);
    return fresh;
  } catch {
    return createId();
  }
}

function asMerchant(value: unknown): ShopCardMerchant | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || typeof row.name !== "string") return null;
  const entries = Array.isArray(row.mobile_entries) ? row.mobile_entries : [];
  return {
    id: row.id,
    name: row.name,
    type: typeof row.type === "string" ? row.type : undefined,
    tags: Array.isArray(row.tags) ? row.tags.filter((tag): tag is string => typeof tag === "string") : [],
    mobile_entries: entries.flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [];
      const item = entry as Record<string, unknown>;
      return [
        {
          platform: String(item.platform ?? ""),
          label: String(item.label ?? ""),
          search_hint: String(item.search_hint ?? ""),
          verified: item.verified === true,
          url: isAllowedExternalUrl(item.url) ? String(item.url) : null,
        },
      ];
    }),
    external_url: isAllowedExternalUrl(row.external_url) ? String(row.external_url) : null,
    floor: typeof row.floor === "number" ? row.floor : null,
    floor_label: typeof row.floor_label === "string" ? row.floor_label : null,
    shop_category: typeof row.shop_category === "string" ? row.shop_category : null,
    logo_url: typeof row.logo_url === "string" && isTrustedLogoUrl(row.logo_url) ? row.logo_url : null,
  };
}

export function parseStoredTurns(raw: unknown): StoredTurn[] {
  if (!Array.isArray(raw)) return [];
  const turns: StoredTurn[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if ((row.role !== "user" && row.role !== "assistant") || typeof row.content !== "string") continue;
    const merchants = Array.isArray(row.merchants)
      ? row.merchants.flatMap((merchant) => {
          const parsed = asMerchant(merchant);
          return parsed ? [parsed] : [];
        })
      : undefined;
    turns.push({
      role: row.role,
      content: row.content,
      merchants,
      followups: parseFollowups(row.followups),
    });
  }
  return turns;
}

export function loadGuideHistory(storage: StorageLike): StoredTurn[] {
  try {
    const raw = storage.getItem(GUIDE_HISTORY_KEY);
    if (!raw) return [];
    return parseStoredTurns(JSON.parse(raw) as unknown);
  } catch {
    return [];
  }
}

export function saveGuideHistory(storage: StorageLike, turns: StoredTurn[]): void {
  try {
    storage.setItem(GUIDE_HISTORY_KEY, JSON.stringify(turns));
  } catch {
    // 存储失败时本轮仍可用，刷新则按新会话
  }
}

export function loadUnfinishedQuestion(storage: StorageLike): string | null {
  try {
    const raw = storage.getItem(GUIDE_UNFINISHED_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function saveUnfinishedQuestion(storage: StorageLike, question: string | null): void {
  try {
    if (!question) storage.removeItem(GUIDE_UNFINISHED_KEY);
    else storage.setItem(GUIDE_UNFINISHED_KEY, question);
  } catch {
    // ignore
  }
}

export function isNearBottom(
  box: { scrollTop: number; scrollHeight: number; clientHeight: number },
  threshold = 80,
): boolean {
  return box.scrollHeight - box.scrollTop - box.clientHeight <= threshold;
}
