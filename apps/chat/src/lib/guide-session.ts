import { isAllowedExternalUrl } from "./external-url";
import { isTrustedLogoUrl, parseFollowups, type ShopCardMerchant } from "./shop-card";

export const GUIDE_SESSION_KEY = "mall-guide-session-id";
export const GUIDE_HISTORY_KEY = "mall-guide-history";
export const GUIDE_UNFINISHED_KEY = "mall-guide-unfinished";
export const UNFINISHED_PROMPT = "上一轮可能没说完，要不要再问一次";
export const BACK_TO_BOTTOM = "回到底部";

export type GuideStorageScope = {
  mallId: string;
  visitorId: string;
};

function scopeToken(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
}

export function guideStorageKeys(scope: GuideStorageScope): {
  session: string;
  history: string;
  unfinished: string;
} {
  const suffix = `${scopeToken(scope.mallId)}:${scopeToken(scope.visitorId)}`;
  return {
    session: `${GUIDE_SESSION_KEY}:${suffix}`,
    history: `${GUIDE_HISTORY_KEY}:${suffix}`,
    unfinished: `${GUIDE_UNFINISHED_KEY}:${suffix}`,
  };
}

/** 把升级前未分桶的旧键迁到当前商场+访客，并删掉旧键，避免换身份后被读走。 */
export function migrateLegacyGuideStorage(storage: StorageLike, scope: GuideStorageScope): void {
  const keys = guideStorageKeys(scope);
  const scopedHasData = Boolean(
    storage.getItem(keys.session) || storage.getItem(keys.history) || storage.getItem(keys.unfinished),
  );
  if (!scopedHasData) {
    const session = storage.getItem(GUIDE_SESSION_KEY);
    const history = storage.getItem(GUIDE_HISTORY_KEY);
    const unfinished = storage.getItem(GUIDE_UNFINISHED_KEY);
    if (session) storage.setItem(keys.session, session);
    if (history) storage.setItem(keys.history, history);
    if (unfinished) storage.setItem(keys.unfinished, unfinished);
  }
  storage.removeItem(GUIDE_SESSION_KEY);
  storage.removeItem(GUIDE_HISTORY_KEY);
  storage.removeItem(GUIDE_UNFINISHED_KEY);
}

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

export function loadGuideSessionId(storage: StorageLike, createId: () => string, scope: GuideStorageScope): string {
  const keys = guideStorageKeys(scope);
  try {
    const existing = storage.getItem(keys.session);
    if (existing && isGuideSessionId(existing)) return existing;
    const fresh = createId();
    storage.setItem(keys.session, fresh);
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

/** 恢复的店卡不能把缓存里的 verified / 链接当凭证，先降为搜索引导，等当前服务器数据。 */
export function sanitizeRestoredMerchants(merchants: ShopCardMerchant[]): ShopCardMerchant[] {
  return merchants.map((merchant) => ({
    ...merchant,
    external_url: null,
    mobile_entries: (merchant.mobile_entries ?? []).map((entry) => ({
      ...entry,
      verified: false,
      url: null,
    })),
  }));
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
      merchants: merchants ? sanitizeRestoredMerchants(merchants) : undefined,
      followups: parseFollowups(row.followups),
    });
  }
  return turns;
}

export function loadGuideHistory(storage: StorageLike, scope: GuideStorageScope): StoredTurn[] {
  try {
    const raw = storage.getItem(guideStorageKeys(scope).history);
    if (!raw) return [];
    return parseStoredTurns(JSON.parse(raw) as unknown);
  } catch {
    return [];
  }
}

export function saveGuideHistory(storage: StorageLike, turns: StoredTurn[], scope: GuideStorageScope): void {
  try {
    storage.setItem(guideStorageKeys(scope).history, JSON.stringify(turns));
  } catch {
    // 存储失败时本轮仍可用，刷新则按新会话
  }
}

export function loadUnfinishedQuestion(storage: StorageLike, scope: GuideStorageScope): string | null {
  try {
    const raw = storage.getItem(guideStorageKeys(scope).unfinished);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function saveUnfinishedQuestion(storage: StorageLike, question: string | null, scope: GuideStorageScope): void {
  try {
    const key = guideStorageKeys(scope).unfinished;
    if (!question) storage.removeItem(key);
    else storage.setItem(key, question);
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
