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
  dinnerSlot: string;
  cinemaAgentId: string;
  cinemaName: string;
  walkMinutes: number;
  filmTitle: string;
  showStartsAt: string;
  showEndsAt: string;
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

function todayYmdUtc8(now = new Date()): string {
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function tomorrowYmdUtc8(now = new Date()): string {
  return todayYmdUtc8(new Date(now.getTime() + 24 * 60 * 60 * 1000));
}

/** 今晚 19:00（UTC+8）的 ISO 瞬间 */
function tonightAt1900Iso(now = new Date()): string {
  const ymd = todayYmdUtc8(now);
  return `${ymd}T19:00:00+08:00`;
}

function beijingHourFromIso(iso: string): number {
  const ms = Date.parse(iso);
  const shifted = new Date(ms + 8 * 60 * 60 * 1000);
  return shifted.getUTCHours();
}

function parseAgentIdFromCardUrl(cardUrl: string): string | null {
  const match = cardUrl.match(/\/api\/agents\/([^/]+)\/card/);
  return match?.[1] ?? null;
}

/** 能力名 → 凭证勾选分组（用于 403 中文提示） */
const SKILL_GROUP: Record<string, "restaurant" | "cinema" | "mall"> = {
  get_restaurant_info: "restaurant",
  get_menu: "restaurant",
  recommend_items: "restaurant",
  check_availability: "restaurant",
  create_reservation_request: "restaurant",
  get_reservation_status: "restaurant",
  get_cinema_info: "cinema",
  list_films: "cinema",
  list_showtimes: "cinema",
  get_seat_map: "cinema",
  hold_seats: "cinema",
  get_ticket_status: "cinema",
  request_refund: "cinema",
  request_exchange: "cinema",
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

type ShowtimeHit = {
  id: string;
  film_title: string;
  starts_at: string;
  ends_at: string;
};

/** 可导入的商场发现演示主流程（CI / 本机共用）；不建订位、不锁座 */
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

  log("5) check_availability（今天 UTC+8，2 人）");
  const date = todayYmdUtc8(now);
  const availRes = await requestJson(fetchImpl, restSkill("check_availability"), {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ date, party_size: 2 }),
  });
  throwIfForbidden(availRes.status, "check_availability", "restaurant", availRes.body);
  if (availRes.status !== 200) {
    throw new Error(
      `check_availability 失败：HTTP ${availRes.status} ${JSON.stringify(availRes.body)}`,
    );
  }
  const slots = (availRes.body as { slots?: string[] }).slots ?? [];
  if (slots.length === 0) {
    throw new Error("今天没有可订时段");
  }
  const evening = slots.find((s) => beijingHourFromIso(s) >= 19);
  const dinnerSlot = evening ?? slots[0]!;
  log(`   晚餐时段：${dinnerSlot}`);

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

  log("7) 跳转影院 Agent Card → list_showtimes");
  const cinemaCardRes = await requestJson(fetchImpl, cinema.card_url);
  if (cinemaCardRes.status !== 200) {
    throw new Error(`读取影院 Card 失败：HTTP ${cinemaCardRes.status}`);
  }
  const cinemaAgentId = cinema.id;
  const cinemaSkill = (skill: string) =>
    `${apiBase}/api/agents/${cinemaAgentId}/skills/${skill}`;

  let showDate = date;
  let showsRes = await requestJson(fetchImpl, cinemaSkill("list_showtimes"), {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ date: showDate }),
  });
  throwIfForbidden(showsRes.status, "list_showtimes", "cinema", showsRes.body);
  if (showsRes.status !== 200) {
    throw new Error(
      `list_showtimes 失败：HTTP ${showsRes.status} ${JSON.stringify(showsRes.body)}`,
    );
  }
  let showtimes = (showsRes.body as { showtimes?: ShowtimeHit[] }).showtimes ?? [];
  if (showtimes.length === 0) {
    showDate = tomorrowYmdUtc8(now);
    log(`   今晚无场次，改试明天 ${showDate}`);
    showsRes = await requestJson(fetchImpl, cinemaSkill("list_showtimes"), {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ date: showDate }),
    });
    throwIfForbidden(showsRes.status, "list_showtimes", "cinema", showsRes.body);
    showtimes = (showsRes.body as { showtimes?: ShowtimeHit[] }).showtimes ?? [];
  }
  if (showtimes.length === 0) {
    throw new Error("今晚和明天都没有可售场次");
  }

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

  const dinnerStartMs = Date.parse(dinnerSlot);
  const readyForShowMs = dinnerStartMs + 90 * 60 * 1000 + walkMinutes * 60 * 1000;
  const fitting = showtimes.find((s) => Date.parse(s.starts_at) >= readyForShowMs);
  if (!fitting) {
    throw new Error("没有找到晚餐约 90 分钟 + 步行之后还能赶得上的场次");
  }
  log(`   选用场次：${fitting.film_title} @ ${fitting.starts_at}（散场 ${fitting.ends_at}）`);

  const floorLabel =
    restaurant.floor === null || restaurant.floor === undefined
      ? "?"
      : `L${restaurant.floor}`;
  const suggestionLine = `建议方案：${dinnerSlot} 在 ${floorLabel} ${restaurant.name} 用餐（约 90 分钟）→ 步行约 ${walkMinutes} 分钟 → 观看《${fitting.film_title}》（${fitting.starts_at} 开场，${fitting.ends_at} 散场）。未创建订位、未锁座。`;
  log(`9) ${suggestionLine}`);

  return {
    mallAgentId,
    mallCardName: mallCard.name,
    restaurantAgentId,
    restaurantName: restaurant.name,
    restaurantFloor: restaurant.floor,
    dinnerSlot,
    cinemaAgentId,
    cinemaName: cinema.name,
    walkMinutes,
    filmTitle: fitting.film_title,
    showStartsAt: fitting.starts_at,
    showEndsAt: fitting.ends_at,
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
