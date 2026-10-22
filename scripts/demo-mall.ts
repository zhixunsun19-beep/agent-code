/**
 * 假装「某人的私人助理 AI」：经商场发现餐厅与影院，只读串联建议方案。
 * 不建订位、不锁座。
 *
 * 用法：
 *   AGENTCODE_CLIENT_TOKEN=xxx pnpm demo:mall
 *
 * 环境变量：
 *   AGENTCODE_API_BASE（默认 http://localhost:4000）
 *   AGENTCODE_CLIENT_TOKEN（必填）
 */

export type DemoMallOptions = {
  apiBase: string;
  clientToken: string;
  /** 注入 fetch（测试用） */
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
};

export type DemoMallResult = {
  mallAgentId: string;
  mallCardName: string;
  restaurantAgentId: string;
  restaurantName: string;
  restaurantFloor: number | null;
  cinemaAgentId: string;
  cinemaName: string;
  walkMinutes: number;
  suggestionLine: string;
};

function requestJson(
  fetchImpl: typeof fetch,
  url: string,
  init?: RequestInit,
): Promise<{ status: number; body: unknown }> {
  return fetchImpl(url, init).then(async (response) => {
    const text = await response.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    return { status: response.status, body };
  });
}

/** 今晚 19:00（UTC+8）的 ISO 瞬间 */
function tonightAt1900Iso(now = new Date()): string {
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}T19:00:00+08:00`;
}

function parseAgentIdFromCardUrl(cardUrl: string): string | null {
  const match = cardUrl.match(/\/api\/agents\/([^/]+)\/card/);
  return match?.[1] ?? null;
}

/** 能力名 → 凭证勾选分组（用于 403 中文提示） */
const SKILL_GROUP: Record<string, "restaurant" | "cinema" | "mall"> = {
  get_restaurant_info: "restaurant",
  ask: "restaurant",
  get_cinema_info: "cinema",
  search_merchants: "mall",
  get_merchant: "mall",
  walking_minutes: "mall",
  get_mall_info: "mall",
};

const GROUP_LABEL: Record<"restaurant" | "cinema" | "mall", string> = {
  restaurant: "餐厅",
  cinema: "影院",
  mall: "商场",
};

function groupForSkill(
  skill: string,
  fallback: "restaurant" | "cinema" | "mall",
): "restaurant" | "cinema" | "mall" {
  return SKILL_GROUP[skill] ?? fallback;
}

function throwIfForbidden(
  status: number,
  skill: string,
  fallbackGroup: "restaurant" | "cinema" | "mall",
  body: unknown,
): void {
  if (status !== 403) {
    return;
  }
  const group = groupForSkill(skill, fallbackGroup);
  throw new Error(
    `凭证缺少「${GROUP_LABEL[group]}」能力组（${skill}）。请在后台「对外接口」勾选对应分组后重试。详情：${JSON.stringify(body)}`,
  );
}

type MerchantHit = {
  id: string;
  name: string;
  type: string;
  floor: number | null;
  tags: string[];
  is_open: boolean;
  card_url: string;
};

/** 可导入的商场发现演示主流程（CI / 本机共用）；只读名片，不订位、不锁座 */
export async function runDemoMall(options: DemoMallOptions): Promise<DemoMallResult> {
  const apiBase = options.apiBase.replace(/\/$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? ((line: string) => console.log(line));
  const auth = { Authorization: `Bearer ${options.clientToken}` };
  const now = new Date();

  log("1) 读取平台入口 /.well-known/agent.json，找商场 Card");
  const discovery = await requestJson(fetchImpl, `${apiBase}/.well-known/agent.json`);
  if (discovery.status !== 200) {
    throw new Error(`读取平台入口失败：HTTP ${discovery.status}`);
  }
  const agents =
    (
      discovery.body as {
        agents?: Array<{ name: string; card: string; business_type?: string }>;
      }
    ).agents ?? [];
  const mallEntry = agents.find((a) => a.business_type === "mall");
  if (!mallEntry) {
    throw new Error("入口列表里没有商场 Agent（business_type===mall）");
  }
  const mallAgentId = parseAgentIdFromCardUrl(mallEntry.card);
  if (!mallAgentId) {
    throw new Error("无法从商场 Card 地址解析 agentId");
  }
  log(`   找到商场：${mallEntry.name}`);

  log("2) 读取商场 Agent Card");
  const mallCardRes = await requestJson(fetchImpl, mallEntry.card);
  if (mallCardRes.status !== 200) {
    throw new Error(`读取商场 Card 失败：HTTP ${mallCardRes.status}`);
  }
  const mallCard = mallCardRes.body as { name: string; skills?: Array<{ name: string }> };
  log(`   Card：${mallCard.name}，能力数 ${(mallCard.skills ?? []).length}`);

  const mallSkill = (skill: string) => `${apiBase}/api/agents/${mallAgentId}/skills/${skill}`;

  log("3) search_merchants：今晚 19:00 营业、标签「适合约会」的餐厅");
  const at19 = tonightAt1900Iso(now);
  const searchRest = await requestJson(fetchImpl, mallSkill("search_merchants"), {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "restaurant",
      tags: ["适合约会"],
      at: at19,
    }),
  });
  throwIfForbidden(searchRest.status, "search_merchants", "mall", searchRest.body);
  if (searchRest.status !== 200) {
    throw new Error(
      `search_merchants(餐厅) 失败：HTTP ${searchRest.status} ${JSON.stringify(searchRest.body)}`,
    );
  }
  const restaurants = (
    (searchRest.body as { merchants?: MerchantHit[] }).merchants ?? []
  ).filter((m) => m.is_open && m.type === "restaurant");
  if (restaurants.length === 0) {
    throw new Error("没有找到今晚 19:00 营业且「适合约会」的餐厅");
  }
  const restaurant = restaurants[0]!;
  log(`   选用餐厅：${restaurant.name}（楼层 ${restaurant.floor ?? "?"}）`);

  log("4) 跳转餐厅 Agent Card");
  const restCardRes = await requestJson(fetchImpl, restaurant.card_url);
  if (restCardRes.status !== 200) {
    throw new Error(`读取餐厅 Card 失败：HTTP ${restCardRes.status}`);
  }
  const restCard = restCardRes.body as { name: string };
  const restaurantAgentId = restaurant.id;
  log(`   Card：${restCard.name}`);

  const restSkill = (skill: string) =>
    `${apiBase}/api/agents/${restaurantAgentId}/skills/${skill}`;

  log("5) get_restaurant_info（只读名片）");
  const restInfo = await requestJson(fetchImpl, restSkill("get_restaurant_info"), {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  throwIfForbidden(restInfo.status, "get_restaurant_info", "restaurant", restInfo.body);
  if (restInfo.status !== 200) {
    throw new Error(
      `get_restaurant_info 失败：HTTP ${restInfo.status} ${JSON.stringify(restInfo.body)}`,
    );
  }
  log(`   店名：${(restInfo.body as { name?: string }).name ?? restaurant.name}`);

  log("6) search_merchants：影院");
  const searchCinema = await requestJson(fetchImpl, mallSkill("search_merchants"), {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "cinema" }),
  });
  throwIfForbidden(searchCinema.status, "search_merchants", "mall", searchCinema.body);
  if (searchCinema.status !== 200) {
    throw new Error(
      `search_merchants(影院) 失败：HTTP ${searchCinema.status} ${JSON.stringify(searchCinema.body)}`,
    );
  }
  const cinemas = ((searchCinema.body as { merchants?: MerchantHit[] }).merchants ?? []).filter(
    (m) => m.type === "cinema",
  );
  if (cinemas.length === 0) {
    throw new Error("商场内没有可发现的影院");
  }
  const cinema = cinemas[0]!;
  log(`   选用影院：${cinema.name}`);

  log("7) 跳转影院 Agent Card → get_cinema_info");
  const cinemaCardRes = await requestJson(fetchImpl, cinema.card_url);
  if (cinemaCardRes.status !== 200) {
    throw new Error(`读取影院 Card 失败：HTTP ${cinemaCardRes.status}`);
  }
  const cinemaAgentId = cinema.id;
  const cinemaSkill = (skill: string) =>
    `${apiBase}/api/agents/${cinemaAgentId}/skills/${skill}`;
  const cinemaInfo = await requestJson(fetchImpl, cinemaSkill("get_cinema_info"), {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  throwIfForbidden(cinemaInfo.status, "get_cinema_info", "cinema", cinemaInfo.body);
  if (cinemaInfo.status !== 200) {
    throw new Error(
      `get_cinema_info 失败：HTTP ${cinemaInfo.status} ${JSON.stringify(cinemaInfo.body)}`,
    );
  }
  log(`   影院：${(cinemaInfo.body as { name?: string }).name ?? cinema.name}`);

  log("8) walking_minutes：餐厅 → 影院");
  const walkRes = await requestJson(fetchImpl, mallSkill("walking_minutes"), {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({
      from_merchant_id: restaurantAgentId,
      to_merchant_id: cinemaAgentId,
    }),
  });
  throwIfForbidden(walkRes.status, "walking_minutes", "mall", walkRes.body);
  if (walkRes.status !== 200) {
    throw new Error(
      `walking_minutes 失败：HTTP ${walkRes.status} ${JSON.stringify(walkRes.body)}`,
    );
  }
  const walkMinutes = (walkRes.body as { minutes: number }).minutes;
  log(`   步行约 ${walkMinutes} 分钟`);

  const floorLabel =
    restaurant.floor === null || restaurant.floor === undefined
      ? "?"
      : `L${restaurant.floor}`;
  const suggestionLine = `建议方案：先去 ${floorLabel} ${restaurant.name} 用餐，再步行约 ${walkMinutes} 分钟到 ${cinema.name}。办理请到店家自己的小程序。未创建订位、未锁座。`;
  log(`9) ${suggestionLine}`);

  return {
    mallAgentId,
    mallCardName: mallCard.name,
    restaurantAgentId,
    restaurantName: restaurant.name,
    restaurantFloor: restaurant.floor,
    cinemaAgentId,
    cinemaName: cinema.name,
    walkMinutes,
    suggestionLine,
  };
}

async function main(): Promise<void> {
  const token = process.env.AGENTCODE_CLIENT_TOKEN?.trim();
  if (!token) {
    console.error("缺少 AGENTCODE_CLIENT_TOKEN。请在后台「对外接口」新建凭证后执行：");
    console.error("  AGENTCODE_CLIENT_TOKEN=你的凭证 pnpm demo:mall");
    process.exitCode = 1;
    return;
  }

  const apiBase = process.env.AGENTCODE_API_BASE?.trim() || "http://localhost:4000";

  try {
    await runDemoMall({ apiBase, clientToken: token });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`演示失败：${message}`);
    process.exitCode = 1;
  }
}

const invokedDirectly =
  typeof process.argv[1] === "string" &&
  (process.argv[1].endsWith("demo-mall.ts") || process.argv[1].endsWith("demo-mall.js"));

if (invokedDirectly) {
  void main();
}
