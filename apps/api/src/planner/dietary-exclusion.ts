/**
 * 忌口排除表（结构化，不靠措辞匹配）。
 *
 * 资料里的忌口（本人 + 同伴）把某些店整家排除后：
 * 1. 这些店的名字、菜名不进任何给模型的上下文（提示词、历史、工具结果）；
 * 2. 聊天里不允许再调这些店的能力；
 * 3. 每一条回复出门前：含这些店名或其菜名的句子整句删掉。
 */

import type { AssistantHttpClient } from "./http-client";

export type ExcludedMerchant = {
  /** 店的 Agent 编号（调能力用） */
  agent_id: string | null;
  /** 商场里的商家编号 */
  merchant_id: string | null;
  name: string;
  /** 这家店的菜名（服务端查的，不给模型看） */
  dishes: string[];
};

export type DietaryExclusion = { merchants: ExcludedMerchant[] };

export const EMPTY_EXCLUSION: DietaryExclusion = { merchants: [] };

export function hasExclusions(ex: DietaryExclusion | null | undefined): ex is DietaryExclusion {
  return Boolean(ex && ex.merchants.length > 0);
}

export function mergeExclusions(
  a: DietaryExclusion | null | undefined,
  b: DietaryExclusion | null | undefined,
): DietaryExclusion {
  const byKey = new Map<string, ExcludedMerchant>();
  for (const m of [...(a?.merchants ?? []), ...(b?.merchants ?? [])]) {
    const key = m.agent_id ?? m.merchant_id ?? m.name;
    const prev = byKey.get(key);
    byKey.set(key, {
      agent_id: m.agent_id ?? prev?.agent_id ?? null,
      merchant_id: m.merchant_id ?? prev?.merchant_id ?? null,
      name: m.name || prev?.name || "",
      dishes: [...new Set([...(prev?.dishes ?? []), ...m.dishes])],
    });
  }
  return { merchants: [...byKey.values()] };
}

/** 会触发删除的词：店名 + 菜名（太短的词不算，免得误伤） */
export function exclusionTerms(ex: DietaryExclusion | null | undefined): string[] {
  if (!ex) return [];
  const terms = new Set<string>();
  for (const m of ex.merchants) {
    if (m.name.trim().length >= 2) terms.add(m.name.trim());
    for (const dish of m.dishes) if (dish.trim().length >= 2) terms.add(dish.trim());
  }
  return [...terms];
}

function exclusionIds(ex: DietaryExclusion): string[] {
  return ex.merchants
    .flatMap((m) => [m.agent_id, m.merchant_id])
    .filter((v): v is string => Boolean(v));
}

export function isExcludedAgent(ex: DietaryExclusion | null | undefined, agentId: string): boolean {
  if (!ex || !agentId) return false;
  return ex.merchants.some((m) => m.agent_id === agentId || m.merchant_id === agentId);
}

/** 文字里含被排除的店名或菜名：整句删掉（句子按 。！？!?；; 和换行切） */
export function scrubExcludedText(text: string, ex: DietaryExclusion | null | undefined): string {
  const terms = exclusionTerms(ex);
  if (terms.length === 0 || !text) return text;
  const pieces = text.match(/[^。！？!?；;\n]*(?:[。！？!?；;]+|\n|$)/g) ?? [text];
  const kept = pieces.filter((piece) => !terms.some((term) => piece.includes(term)));
  return kept
    .join("")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 只要含被排除的店名 / 编号，就算「提到了这家店」 */
function mentionsExcluded(value: unknown, terms: string[], ids: string[]): boolean {
  const flat = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return terms.some((t) => flat.includes(t)) || ids.some((id) => flat.includes(id));
}

/**
 * 工具结果去掉被排除的店：数组里提到这家店的条目整条拿掉，字符串里提到的句子删掉。
 * 结构不变，模型看到的就像这家店不存在。
 */
export function scrubExcludedPayload<T>(value: T, ex: DietaryExclusion | null | undefined): T {
  if (!hasExclusions(ex)) return value;
  const terms = exclusionTerms(ex);
  const ids = exclusionIds(ex);
  const walk = (node: unknown): unknown => {
    if (typeof node === "string") {
      return terms.some((t) => node.includes(t)) ? scrubExcludedText(node, ex) : node;
    }
    if (Array.isArray(node)) {
      return node.filter((item) => !(typeof item === "object" && item !== null && mentionsExcluded(item, terms, ids))).map(walk);
    }
    if (node && typeof node === "object") {
      return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, walk(v)]));
    }
    return node;
  };
  return walk(value) as T;
}

/** 工具结果是 JSON 字符串时用这个 */
export function scrubExcludedJsonString(content: string, ex: DietaryExclusion | null | undefined): string {
  if (!hasExclusions(ex)) return content;
  try {
    return JSON.stringify(scrubExcludedPayload(JSON.parse(content) as unknown, ex));
  } catch {
    return scrubExcludedText(content, ex);
  }
}

/** 店名或标签一看就辣 */
export function isSpicyMerchantLike(merchant: { name: string; tags?: string[] }): boolean {
  const tags = merchant.tags ?? [];
  if (tags.some((t) => /辣|川菜|川味|湘菜/.test(t))) return true;
  return /川味|川菜|麻辣|火锅|香辣|湘菜/.test(merchant.name);
}

function parseAgentId(cardUrl: string | undefined): string | null {
  const match = (cardUrl ?? "").match(/\/api\/agents\/([^/]+)\/card/);
  return match?.[1] ?? null;
}

async function loadDishNames(client: AssistantHttpClient, agentId: string): Promise<string[]> {
  try {
    const res = await client.callSkill(agentId, "get_menu", {});
    if (res.status !== 200) return [];
    const categories =
      (res.body as { categories?: Array<{ items?: Array<{ name?: string }> }> }).categories ?? [];
    return categories.flatMap((c) => (c.items ?? []).map((i) => i.name ?? "")).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * 按忌口在服务端算出整家要排除的店（目前：不吃辣 → 辣店），连同它们的菜名。
 * 只在服务端用，结果不交给模型。
 */
export async function computeDietaryExclusion(
  client: AssistantHttpClient,
  req: { no_spicy?: boolean } | null | undefined,
): Promise<DietaryExclusion> {
  if (!req?.no_spicy) return EMPTY_EXCLUSION;
  try {
    const discovery = await client.discover();
    if (discovery.status !== 200) return EMPTY_EXCLUSION;
    const agents =
      (discovery.body as { agents?: Array<{ name: string; card: string; business_type?: string }> })
        .agents ?? [];
    const merchants: ExcludedMerchant[] = [];
    const allowedAgentIds: string[] = [];
    // 入口里直接列出的餐厅
    for (const a of agents) {
      if (a.business_type === "restaurant" && isSpicyMerchantLike({ name: a.name })) {
        merchants.push({ agent_id: parseAgentId(a.card), merchant_id: null, name: a.name, dishes: [] });
      }
    }
    // 商场里的餐厅
    const mall = agents.find((a) => a.business_type === "mall");
    const mallId = mall ? parseAgentId(mall.card) : null;
    if (mallId) {
      const res = await client.searchMerchants(mallId, { type: "restaurant" });
      const list =
        (res.body as {
          merchants?: Array<{ id: string; name: string; tags?: string[]; card_url?: string }>;
        }).merchants ?? [];
      for (const m of list) {
        if (!isSpicyMerchantLike(m)) {
          const id = parseAgentId(m.card_url);
          if (id) allowedAgentIds.push(id);
          continue;
        }
        {
          merchants.push({
            agent_id: parseAgentId(m.card_url),
            merchant_id: m.id,
            name: m.name,
            dishes: [],
          });
        }
      }
    }
    const merged = mergeExclusions(EMPTY_EXCLUSION, { merchants });
    // 合规店也有的菜（米饭、可乐…）不算「被排除的菜」，免得误删正常方案的句子
    const allowedDishes = new Set(
      (await Promise.all(allowedAgentIds.map((id) => loadDishNames(client, id)))).flat(),
    );
    await Promise.all(
      merged.merchants.map(async (m) => {
        if (m.agent_id) {
          m.dishes = (await loadDishNames(client, m.agent_id)).filter((d) => !allowedDishes.has(d));
        }
      }),
    );
    return merged;
  } catch {
    return EMPTY_EXCLUSION;
  }
}
