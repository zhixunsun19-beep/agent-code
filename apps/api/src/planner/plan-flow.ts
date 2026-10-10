/**
 * 约会方案编排（C21b / C21f / C21g / C21h）：经 HTTP 查商场/餐厅/影院，代码排时间算钱。
 * C21g：按「只吃饭 / 只看电影 / 都要」组方案；人数进空位与算价。
 * C21h：一家店一套方案；饭钱/人均/代表菜原样用店家 recommend_items 返回值，助理不重算。
 */

import {
  addBeijingDays,
  beijingHm,
  beijingWeekdayLabel,
  beijingYmd,
  parseYmd,
} from "../beijing-time";
import type { AssistantHttpClient } from "./http-client";
import { EVENING_START_HM, type DateActivities, type DateRequirements } from "./requirements";
import {
  beijingHmFromIso,
  buildEatThenWatchTimeline,
  buildWatchThenEatTimeline,
  formatYuanFromCents,
  hmToMinutes,
  pickContiguousSeats,
  withinShowWindow,
  type DateTimeline,
} from "./schedule";

/** 店家配好的一桌菜（原样存进方案，追问菜单时直接展示） */
export type StoredMenuItem = {
  item_id: string;
  name: string;
  quantity: number;
  unit_price_cents: number;
  subtotal_cents: number;
  reason?: string;
  category?: string;
  kind?: string;
};

export type StoredHighlight = {
  name: string;
  unit_price_cents: number;
  quantity: number;
  subtotal_cents: number;
  reason?: string;
};

export type DatePlanOption = {
  id: string;
  activities: DateActivities;
  party_size: number;
  restaurant_agent_id: string | null;
  restaurant_merchant_id: string | null;
  restaurant_name: string | null;
  restaurant_address: string | null;
  restaurant_floor: number | null;
  dinner_start: string | null;
  dinner_end: string | null;
  /** 人均（分）——来自店家 per_capita_cents */
  menu_per_capita_cents: number;
  /** 饭钱总价（分）——来自店家 total_cents */
  menu_estimate_cents: number;
  /** 展示用：人均×人数 + 代表菜 */
  menu_summary: string;
  /** 店家完整菜单（C21h） */
  menu_items?: StoredMenuItem[];
  /** 4–6 道代表菜（C21h） */
  menu_highlights?: StoredHighlight[];
  /** 店家是否报在预算内 */
  menu_within_budget?: boolean | null;
  /** 同店其他可订时段一句话 */
  other_slots_note?: string | null;
  cinema_agent_id: string | null;
  cinema_merchant_id: string | null;
  cinema_name: string | null;
  cinema_address: string | null;
  cinema_floor: number | null;
  walk_minutes: number;
  showtime_id: string | null;
  film_title: string | null;
  show_format: string | null;
  show_start: string | null;
  show_end: string | null;
  ticket_unit_cents: number;
  ticket_total_cents: number;
  seat_labels: string[];
  total_cents: number;
  budget_cents: number;
  within_budget: boolean;
  over_budget_cents: number;
  timeline: DateTimeline | null;
  /** 界面展示用大白话摘要（代码生成，不采用模型编造的时间价格） */
  summary_lines: string[];
  /** 本方案相对原条件放宽了什么 */
  relaxed?: string | null;
  /** 推荐理由（代码生成，含忌口说明） */
  reason_note?: string | null;
};

export type PlanFlowResult = {
  requirements: DateRequirements;
  options: DatePlanOption[];
  failure_reason: string | null;
  suggestions: string[];
  /** 并行查询中跳过的商家说明 */
  skipped_notes?: string[];
  /** 只有一家合适时的说明 */
  only_one_note?: string | null;
  /** 诊断：为何原条件排不出（给双路方案用） */
  diagnosis?: {
    latest_already_passed?: boolean;
    now_hm?: string;
    latest_hm?: string | null;
  };
};

type Merchant = {
  id: string;
  name: string;
  type: string;
  floor: number | null;
  tags: string[];
  is_open: boolean;
  card_url: string;
  address?: string;
};

type Showtime = {
  id: string;
  film_title: string;
  format?: string;
  starts_at: string;
  ends_at: string;
  price_cents: number;
  /** 影院按时段/票种算好的实际单价；有就以它为准（普通票 = adult） */
  prices_by_ticket_type?: { adult?: number; student?: number; child?: number };
  remaining_seats?: number;
};

/** 方案里写的票价必须和出票时影院收的一致：优先用影院给的普通票实际单价 */
export function adultUnitPriceCents(show: {
  price_cents?: number;
  prices_by_ticket_type?: { adult?: number };
}): number {
  const adult = show.prices_by_ticket_type?.adult;
  if (typeof adult === "number" && Number.isFinite(adult) && adult > 0) return adult;
  return Number(show.price_cents ?? 0);
}

function parseAgentId(cardUrl: string): string | null {
  const match = cardUrl.match(/\/api\/agents\/([^/]+)\/card/);
  return match?.[1] ?? null;
}

function beijingHmLabel(iso: string): string {
  const ms = Date.parse(iso) + 8 * 60 * 60 * 1000;
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/** 10 月 10 日 周六 */
export function formatChineseDateLabel(ymd: string): string {
  const normalized = parseYmd(ymd);
  if (!normalized) return ymd;
  const [, m, d] = normalized.split("-").map(Number) as [number, number, number];
  const weekday = beijingWeekdayLabel(normalized);
  return `${m} 月 ${d} 日${weekday ? ` ${weekday}` : ""}`;
}

/** 北京日历日 + 时刻，方案摘要里日期写清楚（10 月 10 日 周六 12:30） */
function beijingDateHmLabel(iso: string): string {
  const ms = Date.parse(iso) + 8 * 60 * 60 * 1000;
  const d = new Date(ms);
  const ymd = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
  return `${formatChineseDateLabel(ymd)} ${beijingHmLabel(iso)}`;
}

/** 忌口：标签或店名含辣/川 → 跳过 */
export function isSpicyMerchant(merchant: { name: string; tags?: string[] }): boolean {
  const tags = merchant.tags ?? [];
  if (tags.some((t) => /辣|川菜|川味|湘菜/.test(t))) return true;
  if (/川味|川菜|麻辣|火锅|香辣|湘菜/.test(merchant.name)) return true;
  return false;
}

/** 一看名字就辣的菜（店家没回辣度时的兜底核对） */
const SPICY_DISH = /辣|麻婆|口水|水煮|毛血旺|剁椒|干锅|泡椒|椒麻|麻辣|红油|酸菜鱼|小龙虾|担担/;
const CILANTRO_DISH = /香菜|芫荽/;
const MEAT_DISH = /鸡|鸭|鹅|牛|羊|猪|肉|排骨|鱼|虾|蟹|贝|鳗|培根|火腿|三文|金枪|刺身|寿司/;

/**
 * 忌口硬过滤（用户本人 + 资料里提到的同伴）：店家配的菜里只要有一道犯忌，
 * 整家店这一轮就不出方案，不拿「放宽」凑数。返回犯忌的菜名，没有则 null。
 */
export function dietaryViolation(
  req: Pick<DateRequirements, "no_spicy" | "no_cilantro" | "vegetarian">,
  dishNames: string[],
): string | null {
  for (const name of dishNames) {
    if (req.no_spicy && SPICY_DISH.test(name)) return name;
    if (req.no_cilantro && CILANTRO_DISH.test(name)) return name;
    if (req.vegetarian && MEAT_DISH.test(name)) return name;
  }
  return null;
}

function hasDietaryConstraint(req: DateRequirements): boolean {
  return Boolean(req.no_spicy || req.no_cilantro || req.vegetarian);
}

function dietaryLabel(req: DateRequirements): string {
  const parts: string[] = [];
  if (req.no_spicy) parts.push("不吃辣");
  if (req.no_cilantro) parts.push("不吃香菜");
  if (req.vegetarian) parts.push("吃素");
  return parts.join("、");
}

/** 「今晚/晚上」：只要 17:00 以后（北京时间）的饭点和场次 */
function eveningOk(iso: string, req: Pick<DateRequirements, "evening">): boolean {
  if (!req.evening) return true;
  return hmToMinutes(beijingHmFromIso(iso)) >= hmToMinutes(EVENING_START_HM);
}

function buildSummary(option: DatePlanOption): string[] {
  const budgetLine =
    option.budget_cents <= 0
      ? `总价约 ¥${formatYuanFromCents(option.total_cents)}（未设预算，未做比对）`
      : option.within_budget
        ? `总价约 ¥${formatYuanFromCents(option.total_cents)}，在预算内`
        : `总价约 ¥${formatYuanFromCents(option.total_cents)}，超出预算 ¥${formatYuanFromCents(option.over_budget_cents)}`;

  const lines: string[] = [];

  if (option.activities !== "watch_only" && option.dinner_start && option.restaurant_name) {
    const floor =
      option.restaurant_floor != null ? `${option.restaurant_floor} 楼` : "商场内";
    const place = option.restaurant_address
      ? `${option.restaurant_name}，${option.restaurant_address}`
      : option.restaurant_name;
    lines.push(
      `${beijingDateHmLabel(option.dinner_start)} 到「${place}」（${floor}）吃饭，${option.menu_summary}`,
    );
  }

  if (option.activities === "both" && option.timeline && option.show_start && option.show_end) {
    if (option.timeline.order === "eat_then_watch") {
      lines.push(
        `${beijingDateHmLabel(option.timeline.leaveAtIso)} 出发，步行约 ${option.walk_minutes} 分钟到影院`,
      );
      lines.push(
        `${beijingDateHmLabel(option.show_start)}–${beijingHmLabel(option.show_end)} 看《${option.film_title}》${option.show_format ? `（${option.show_format}）` : ""}，票价 ¥${formatYuanFromCents(option.ticket_unit_cents)} × ${option.party_size} 人 = ¥${formatYuanFromCents(option.ticket_total_cents)}`,
      );
    } else {
      const cinemaFloor =
        option.cinema_floor != null ? `${option.cinema_floor} 楼` : "商场内";
      const cinemaPlace = option.cinema_address
        ? `${option.cinema_name}，${option.cinema_address}`
        : option.cinema_name;
      lines.unshift(
        `${beijingDateHmLabel(option.show_start)}–${beijingHmLabel(option.show_end)} 在「${cinemaPlace}」（${cinemaFloor}）看《${option.film_title}》，票价 ¥${formatYuanFromCents(option.ticket_unit_cents)} × ${option.party_size} 人 = ¥${formatYuanFromCents(option.ticket_total_cents)}`,
      );
      lines.splice(
        1,
        0,
        `${beijingDateHmLabel(option.timeline.leaveAtIso)} 出发，步行约 ${option.walk_minutes} 分钟到餐厅`,
      );
    }
  } else if (
    option.activities === "watch_only" &&
    option.show_start &&
    option.show_end &&
    option.cinema_name
  ) {
    const cinemaFloor =
      option.cinema_floor != null ? `${option.cinema_floor} 楼` : "商场内";
    const cinemaPlace = option.cinema_address
      ? `${option.cinema_name}，${option.cinema_address}`
      : option.cinema_name;
    lines.push(
      `${beijingDateHmLabel(option.show_start)}–${beijingHmLabel(option.show_end)} 在「${cinemaPlace}」（${cinemaFloor}）看《${option.film_title}》，票价 ¥${formatYuanFromCents(option.ticket_unit_cents)} × ${option.party_size} 人 = ¥${formatYuanFromCents(option.ticket_total_cents)}`,
    );
  }

  lines.push(budgetLine);
  if (option.relaxed) lines.push(`（已放宽：${option.relaxed}）`);
  // 忌口/理由放在方案说明最前，方便一眼看到
  if (option.reason_note) lines.unshift(option.reason_note);
  return lines;
}

async function loadMerchants(
  client: AssistantHttpClient,
  mallAgentId: string,
  type: "restaurant" | "cinema",
  atIso: string,
): Promise<{ merchants: Merchant[]; error: string | null }> {
  try {
    const res = await client.searchMerchants(mallAgentId, { type, at: atIso });
    if (res.status !== 200) {
      return { merchants: [], error: `查${type === "restaurant" ? "餐厅" : "影院"}时没查到` };
    }
    const merchants = ((res.body as { merchants?: Merchant[] }).merchants ?? []).filter(
      (m) => m.is_open !== false,
    );
    return { merchants, error: null };
  } catch {
    return { merchants: [], error: `查${type === "restaurant" ? "餐厅" : "影院"}时出错` };
  }
}

type RecommendBody = {
  items?: Array<{
    item_id?: string;
    name: string;
    quantity?: number;
    unit_price_cents?: number;
    subtotal_cents?: number;
    reason?: string;
    category?: string;
    kind?: string;
  }>;
  highlights?: Array<{
    name: string;
    unit_price_cents?: number;
    quantity?: number;
    subtotal_cents?: number;
    reason?: string;
  }>;
  total_cents?: number;
  per_capita_cents?: number;
  within_budget?: boolean | null;
  budget_shortfall_cents?: number;
};

type RestaurantBundle = {
  restaurant: Merchant;
  restaurantAgentId: string;
  slots: string[];
  perCapitaCents: number;
  menuEstimateCents: number;
  menuSummary: string;
  menuItems: StoredMenuItem[];
  menuHighlights: StoredHighlight[];
  menuWithinBudget: boolean | null;
  walkMinutes: number;
  skipped?: string;
};

/** 原样转述店家 recommend_items：总价、人均、代表菜，助理不重算 */
export function buildMenuPricing(
  recommendBody: RecommendBody | null,
  partySize: number,
): {
  perCapitaCents: number;
  menuEstimateCents: number;
  menuSummary: string;
  menuItems: StoredMenuItem[];
  menuHighlights: StoredHighlight[];
  menuWithinBudget: boolean | null;
} {
  const total = Number(recommendBody?.total_cents ?? 0);
  const perCapitaCents =
    typeof recommendBody?.per_capita_cents === "number" &&
    Number.isFinite(recommendBody.per_capita_cents)
      ? Math.round(recommendBody.per_capita_cents)
      : total > 0 && partySize > 0
        ? Math.round(total / partySize)
        : 0;
  const menuEstimateCents = total > 0 ? total : perCapitaCents * partySize;
  const menuItems: StoredMenuItem[] = (recommendBody?.items ?? []).map((i) => ({
    item_id: String(i.item_id ?? ""),
    name: i.name,
    quantity: Number(i.quantity ?? 1),
    unit_price_cents: Number(i.unit_price_cents ?? 0),
    subtotal_cents: Number(
      i.subtotal_cents ?? Number(i.unit_price_cents ?? 0) * Number(i.quantity ?? 1),
    ),
    reason: i.reason,
    category: i.category,
    kind: i.kind,
  }));
  const rawHighlights = recommendBody?.highlights ?? [];
  const menuHighlights: StoredHighlight[] =
    rawHighlights.length > 0
      ? rawHighlights.slice(0, 6).map((h) => ({
          name: h.name,
          unit_price_cents: Number(h.unit_price_cents ?? 0),
          quantity: Number(h.quantity ?? 1),
          subtotal_cents: Number(h.subtotal_cents ?? 0),
          reason: h.reason,
        }))
      : menuItems
          .filter((i) => i.kind !== "staple" && i.kind !== "drink")
          .slice(0, 6)
          .map((i) => ({
            name: i.name,
            unit_price_cents: i.unit_price_cents,
            quantity: i.quantity,
            subtotal_cents: i.subtotal_cents,
            reason: i.reason,
          }));
  const names = menuHighlights.map((h) => h.name).filter(Boolean);
  const pricePart =
    perCapitaCents > 0
      ? `人均约 ¥${formatYuanFromCents(perCapitaCents)} × ${partySize} 人 ≈ ¥${formatYuanFromCents(menuEstimateCents)}`
      : "按店内推荐估价";
  const menuSummary =
    names.length > 0 ? `${pricePart}（代表菜：${names.join("、")}）` : pricePart;
  return {
    perCapitaCents,
    menuEstimateCents,
    menuSummary,
    menuItems,
    menuHighlights,
    menuWithinBudget:
      recommendBody?.within_budget === undefined ? null : recommendBody.within_budget,
  };
}

/** 把完整菜单格式化成聊天用短行（无表格） */
export function formatStoredMenuForReply(option: DatePlanOption): string {
  const items = option.menu_items ?? [];
  if (items.length === 0) {
    return "这套方案还没有存下具体菜单，再说一下需求我重新帮你配。";
  }
  const lines = items.map(
    (i) =>
      `· ${i.name} ×${i.quantity}｜小计 ¥${formatYuanFromCents(i.subtotal_cents)}`,
  );
  lines.push(
    `合计 ¥${formatYuanFromCents(option.menu_estimate_cents)}（人均约 ¥${formatYuanFromCents(option.menu_per_capita_cents)} × ${option.party_size} 人）`,
  );
  const title = option.restaurant_name ? `「${option.restaurant_name}」` : "本套";
  return `${title}完整菜单（与第一轮同一份）：\n${lines.join("\n")}`;
}

function formatOtherSlotsNote(
  restaurantName: string,
  slots: string[],
  chosen: string,
): string | null {
  const others = slots.filter((s) => s !== chosen);
  if (others.length === 0) return null;
  const hms = slots
    .map((s) => beijingHmLabel(s))
    .sort();
  const first = hms[0];
  const last = hms[hms.length - 1];
  if (!first || !last) return null;
  if (first === last) return null;
  return `「${restaurantName}」${first}–${last} 每半小时都能订，本方案先按 ${beijingHmLabel(chosen)}`;
}

async function loadRestaurantBundle(
  client: AssistantHttpClient,
  mallAgentId: string,
  cinema: Merchant | null,
  restaurant: Merchant,
  req: DateRequirements,
  budgetCents: number,
): Promise<RestaurantBundle | null> {
  const restaurantAgentId = parseAgentId(restaurant.card_url);
  if (!restaurantAgentId) return null;

  const tasks: Array<Promise<unknown>> = [
    client.callSkill(restaurantAgentId, "check_availability", {
      date: req.date,
      party_size: req.party_size,
    }),
    // C21h：按真实人数与总预算让店家配一桌
    client.callSkill(restaurantAgentId, "recommend_items", {
      party_size: req.party_size,
      ...(budgetCents > 0 ? { budget_cents: budgetCents } : {}),
      constraints: {
        ...(req.no_spicy ? { no_spicy: true } : {}),
        ...(req.vegetarian ? { vegetarian: true } : {}),
        ...(req.no_cilantro ? { no_cilantro: true } : {}),
      },
    }),
  ];
  if (cinema) {
    tasks.push(
      client.walkingMinutes(mallAgentId, {
        from_merchant_id: restaurant.id,
        to_merchant_id: cinema.id,
      }),
    );
  }

  const settled = await Promise.allSettled(tasks);
  const avail = settled[0]?.status === "fulfilled" ? (settled[0].value as Awaited<ReturnType<AssistantHttpClient["callSkill"]>>) : null;
  const recommend = settled[1]?.status === "fulfilled" ? (settled[1].value as Awaited<ReturnType<AssistantHttpClient["callSkill"]>>) : null;
  const walkRes =
    cinema && settled[2]?.status === "fulfilled"
      ? (settled[2].value as Awaited<ReturnType<AssistantHttpClient["walkingMinutes"]>>)
      : null;

  const emptyMenu = {
    perCapitaCents: 0,
    menuEstimateCents: 0,
    menuSummary: "",
    menuItems: [] as StoredMenuItem[],
    menuHighlights: [] as StoredHighlight[],
    menuWithinBudget: null as boolean | null,
  };

  if (!avail || avail.status !== 200) {
    return {
      restaurant,
      restaurantAgentId,
      slots: [],
      ...emptyMenu,
      walkMinutes: 3,
      skipped: `「${restaurant.name}」空位没查到，已跳过`,
    };
  }

  const slots = (avail.body as { slots?: string[] }).slots ?? [];
  if (slots.length === 0) {
    return {
      restaurant,
      restaurantAgentId,
      slots: [],
      ...emptyMenu,
      walkMinutes: 3,
      skipped: `「${restaurant.name}」${req.date} 坐不下 ${req.party_size} 人`,
    };
  }

  const pricing = buildMenuPricing(
    recommend && recommend.status === 200 ? (recommend.body as RecommendBody) : null,
    req.party_size,
  );

  // 忌口是硬条件：配不出合规菜单、或菜单里有犯忌的菜，这家店这轮就不出
  if (hasDietaryConstraint(req)) {
    if (!recommend || recommend.status !== 200 || pricing.menuItems.length === 0) {
      return {
        restaurant,
        restaurantAgentId,
        slots: [],
        ...emptyMenu,
        walkMinutes: 3,
        skipped: `另有 1 家店按忌口（${dietaryLabel(req)}）配不出合规的菜，没排`,
      };
    }
    const bad = dietaryViolation(req, [
      ...pricing.menuItems.map((i) => i.name),
      ...pricing.menuHighlights.map((h) => h.name),
    ]);
    if (bad) {
      return {
        restaurant,
        restaurantAgentId,
        slots: [],
        ...emptyMenu,
        walkMinutes: 3,
        skipped: `另有 1 家店按忌口（${dietaryLabel(req)}）配不出合规的菜，没排`,
      };
    }
  }
  const walkMinutes =
    walkRes && walkRes.status === 200
      ? Number((walkRes.body as { minutes?: number }).minutes ?? 3)
      : 3;

  return {
    restaurant,
    restaurantAgentId,
    slots,
    perCapitaCents: pricing.perCapitaCents,
    menuEstimateCents: pricing.menuEstimateCents,
    menuSummary: pricing.menuSummary,
    menuItems: pricing.menuItems,
    menuHighlights: pricing.menuHighlights,
    menuWithinBudget: pricing.menuWithinBudget,
    walkMinutes,
  };
}

/**
 * C21h：一家店只出一套方案（选最合适的时段）；同店不凑第二套。
 * 影院方案按 showtime 去重。
 */
function diversifyOptions(
  rawOptions: DatePlanOption[],
  maxOptions: number,
  partySize: number,
  avoidOptionIds: string[] = [],
): { selected: DatePlanOption[]; onlyOneNote: string | null } {
  if (rawOptions.length === 0) return { selected: [], onlyOneNote: null };
  // 「还有别的吗」：上一轮给过的排到最后，有新组合就先给新的
  const avoid = new Set(avoidOptionIds);
  const options = [
    ...rawOptions.filter((o) => !avoid.has(o.id)),
    ...rawOptions.filter((o) => avoid.has(o.id)),
  ];

  const selected: DatePlanOption[] = [];
  const usedRestaurants = new Set<string>();
  const usedShowtimes = new Set<string>();

  // 只看电影：先每部片各出一场（尽量不同的片），不够再按不同场次补
  if (options.every((o) => o.activities === "watch_only")) {
    for (const pass of ["new_film", "any"] as const) {
      for (const opt of options) {
        if (selected.length >= maxOptions) break;
        const showKey = opt.showtime_id ?? opt.id;
        if (usedShowtimes.has(showKey)) continue;
        if (pass === "new_film" && selected.some((p) => p.film_title === opt.film_title)) continue;
        usedShowtimes.add(showKey);
        selected.push(opt);
      }
    }
  }

  for (const opt of options) {
    if (selected.length >= maxOptions) break;
    if (opt.activities === "watch_only") {
      const showKey = opt.showtime_id ?? opt.id;
      if (usedShowtimes.has(showKey)) continue;
      usedShowtimes.add(showKey);
      selected.push(opt);
      continue;
    }
    const restKey = opt.restaurant_merchant_id ?? opt.id;
    if (usedRestaurants.has(restKey)) continue;
    usedRestaurants.add(restKey);
    selected.push(opt);
  }

  const uniqueRestaurants = new Set(
    options
      .map((o) => o.restaurant_merchant_id)
      .filter((id): id is string => Boolean(id)),
  );

  // 餐厅不够凑 2–3 套时（例如按忌口只剩一家），吃饭+电影按「不同的片 / 不同的开场」补足，
  // 每套必须真不一样：片名不同，或开场相差至少 60 分钟。
  const minWanted = Math.min(2, maxOptions);
  let filledByShow = false;
  if (selected.length < minWanted && selected.every((o) => o.activities === "both")) {
    const distinctFrom = (opt: DatePlanOption) =>
      selected.every((picked) => {
        if (picked.showtime_id === opt.showtime_id) return false;
        if (picked.film_title !== opt.film_title) return true;
        const gap = Math.abs(Date.parse(picked.show_start ?? "") - Date.parse(opt.show_start ?? ""));
        return Number.isFinite(gap) && gap >= 60 * 60_000;
      });
    // 第一遍：先补「还没出现过的片」，让 2–3 套尽量是不同的电影；第二遍再按不同开场补
    for (const pass of ["new_film", "any"] as const) {
      for (const opt of options) {
        if (selected.length >= maxOptions) break;
        if (opt.activities !== "both" || selected.includes(opt)) continue;
        if (pass === "new_film" && selected.some((p) => p.film_title === opt.film_title)) continue;
        if (!distinctFrom(opt)) continue;
        selected.push(opt);
        filledByShow = true;
      }
    }
  } else if (selected.length > 1 && selected.every((o) => o.activities === "both")) {
    // 多家店时：同一部片重复了，就给后面那家换成同店能排上的另一部片
    for (let i = 1; i < selected.length; i += 1) {
      const cur = selected[i]!;
      const filmsBefore = new Set(selected.slice(0, i).map((o) => o.film_title));
      if (!filmsBefore.has(cur.film_title)) continue;
      const usedFilms = new Set(selected.map((o) => o.film_title));
      const swap = options.find(
        (o) =>
          o.restaurant_merchant_id === cur.restaurant_merchant_id &&
          !usedFilms.has(o.film_title) &&
          !selected.includes(o),
      );
      if (swap) selected[i] = swap;
    }
  }
  if (filledByShow && uniqueRestaurants.size === 1) {
    const name = selected[0]?.restaurant_name ?? "这家";
    return {
      selected,
      onlyOneNote: `合适的餐厅只有「${name}」这一家，按不同场次给你配了 ${selected.length} 套`,
    };
  }

  let onlyOneNote: string | null = null;
  if (selected.length === 1 && uniqueRestaurants.size <= 1) {
    onlyOneNote = "只有这一家合适";
  } else if (
    selected.length > 0 &&
    selected.length === uniqueRestaurants.size &&
    uniqueRestaurants.size <= maxOptions &&
    options.every((o) => o.activities === "eat_only" || o.restaurant_merchant_id)
  ) {
    // 能坐下的店刚好就这些
    if (uniqueRestaurants.size === selected.length && selected.length < maxOptions) {
      onlyOneNote = `能坐下 ${partySize} 人的只有这 ${selected.length} 家`;
    } else if (uniqueRestaurants.size === selected.length) {
      onlyOneNote = `能坐下 ${partySize} 人的只有这 ${selected.length} 家`;
    }
  }

  return { selected, onlyOneNote };
}

async function discoverMall(
  client: AssistantHttpClient,
): Promise<{ mallAgentId: string | null; failure: string | null }> {
  const discovery = await client.discover();
  if (discovery.status !== 200) {
    return { mallAgentId: null, failure: "无法读取平台入口" };
  }
  const agents =
    (
      discovery.body as {
        agents?: Array<{ name: string; card: string; business_type?: string }>;
      }
    ).agents ?? [];
  const mallEntry = agents.find((a) => a.business_type === "mall");
  const mallAgentId = mallEntry ? parseAgentId(mallEntry.card) : null;
  if (!mallAgentId) {
    return { mallAgentId: null, failure: "入口列表里没有商场 Agent" };
  }
  return { mallAgentId, failure: null };
}

async function tryBuildEatOnly(input: {
  client: AssistantHttpClient;
  requirements: DateRequirements;
  now: Date;
  maxOptions: number;
  relaxed?: string | null;
}): Promise<PlanFlowResult> {
  const req = input.requirements;
  const budgetCents = Math.round(req.budget_yuan * 100);
  const skipped_notes: string[] = [];
  const suggestions: string[] = [];

  const { mallAgentId, failure } = await discoverMall(input.client);
  if (!mallAgentId) {
    return {
      requirements: req,
      options: [],
      failure_reason: failure,
      suggestions: failure === "无法读取平台入口" ? ["确认 API 已启动"] : [],
      skipped_notes,
    };
  }

  const atIso = `${req.date}T18:00:00+08:00`;
  const restResult = await loadMerchants(input.client, mallAgentId, "restaurant", atIso);
  if (restResult.error) skipped_notes.push(restResult.error);

  let restaurants = restResult.merchants;
  if (req.no_spicy) {
    // 硬过滤：辣店一家都不留，哪怕只剩零家
    const spicy = restaurants.filter((m) => isSpicyMerchant(m));
    restaurants = restaurants.filter((m) => !isSpicyMerchant(m));
    if (spicy.length > 0) {
      skipped_notes.push(
        // 不写店名：被忌口排除的店不进任何给模型 / 用户的文字
        `另有 ${spicy.length} 家偏辣的店按忌口（不吃辣）没排`,
      );
    }
  }
  if (restaurants.length === 0) {
    return {
      requirements: req,
      options: [],
      failure_reason: req.no_spicy
        ? "按忌口（不吃辣）商场里没有合适的餐厅"
        : "商场里没有营业中的餐厅",
      suggestions: ["换一天或放宽时间"],
      skipped_notes,
    };
  }

  const bundles = await Promise.all(
    restaurants.map((r) =>
      loadRestaurantBundle(input.client, mallAgentId, null, r, req, budgetCents),
    ),
  );

  const candidates: DatePlanOption[] = [];
  for (const bundle of bundles) {
    if (!bundle) continue;
    if (bundle.skipped) skipped_notes.push(bundle.skipped);
    if (bundle.slots.length === 0) continue;

    const futureSlots = bundle.slots
      .filter((s) => Date.parse(s) > input.now.getTime() && eveningOk(s, req))
      .sort((a, b) => Date.parse(a) - Date.parse(b));
    // 一家店只出一套：选最早可订时段，其他时段一句话带过
    const slot = futureSlots[0];
    if (!slot) continue;

    const dinnerEnd = new Date(
      Date.parse(slot) + req.dinner_minutes * 60_000,
    ).toISOString();
    const hasBudget = budgetCents > 0;
    const total = bundle.menuEstimateCents;
    const within =
      bundle.menuWithinBudget != null
        ? bundle.menuWithinBudget
        : !hasBudget || total <= budgetCents;
    const otherNote = formatOtherSlotsNote(
      bundle.restaurant.name,
      futureSlots,
      slot,
    );
    const option: DatePlanOption = {
      id: `${bundle.restaurant.id}:eat:${slot}`,
      activities: "eat_only",
      party_size: req.party_size,
      restaurant_agent_id: bundle.restaurantAgentId,
      restaurant_merchant_id: bundle.restaurant.id,
      restaurant_name: bundle.restaurant.name,
      restaurant_address: bundle.restaurant.address?.trim() || null,
      restaurant_floor: bundle.restaurant.floor,
      dinner_start: slot,
      dinner_end: dinnerEnd,
      menu_per_capita_cents: bundle.perCapitaCents,
      menu_estimate_cents: bundle.menuEstimateCents,
      menu_summary: bundle.menuSummary,
      menu_items: bundle.menuItems,
      menu_highlights: bundle.menuHighlights,
      menu_within_budget: bundle.menuWithinBudget,
      other_slots_note: otherNote,
      cinema_agent_id: null,
      cinema_merchant_id: null,
      cinema_name: null,
      cinema_address: null,
      cinema_floor: null,
      walk_minutes: 0,
      showtime_id: null,
      film_title: null,
      show_format: null,
      show_start: null,
      show_end: null,
      ticket_unit_cents: 0,
      ticket_total_cents: 0,
      seat_labels: [],
      total_cents: total,
      budget_cents: budgetCents,
      within_budget: within,
      over_budget_cents: within || !hasBudget ? 0 : total - budgetCents,
      timeline: null,
      summary_lines: [],
      relaxed: input.relaxed ?? null,
      reason_note: hasDietaryConstraint(req)
        ? `推荐「${bundle.restaurant.name}」：按忌口（${dietaryLabel(req)}）避开了辣店和犯忌的菜`
        : null,
    };
    option.summary_lines = buildSummary(option);
    if (otherNote) option.summary_lines.push(otherNote);
    candidates.push(option);
  }

  candidates.sort((a, b) => {
    if (a.within_budget !== b.within_budget) return a.within_budget ? -1 : 1;
    return Date.parse(a.dinner_start!) - Date.parse(b.dinner_start!);
  });

  const { selected, onlyOneNote } = diversifyOptions(
    candidates,
    input.maxOptions,
    req.party_size,
    req.avoid_option_ids ?? [],
  );
  if (selected.length === 0) {
    if (skipped_notes.some((n) => /坐不下/.test(n))) {
      suggestions.push("换一家餐厅或换个时段");
    }
    return {
      requirements: req,
      options: [],
      failure_reason: "排不出合适的用餐方案",
      suggestions: suggestions.length > 0 ? suggestions : ["换一家餐厅或换个时段"],
      skipped_notes,
    };
  }

  return {
    requirements: req,
    options: selected,
    failure_reason: null,
    suggestions: [],
    skipped_notes,
    only_one_note: onlyOneNote,
  };
}

async function tryBuildWatchOnly(input: {
  client: AssistantHttpClient;
  requirements: DateRequirements;
  now: Date;
  maxOptions: number;
  relaxed?: string | null;
}): Promise<PlanFlowResult> {
  const req = input.requirements;
  const budgetCents = Math.round(req.budget_yuan * 100);
  const skipped_notes: string[] = [];

  const { mallAgentId, failure } = await discoverMall(input.client);
  if (!mallAgentId) {
    return {
      requirements: req,
      options: [],
      failure_reason: failure,
      suggestions: [],
      skipped_notes,
    };
  }

  const atIso = `${req.date}T18:00:00+08:00`;
  const cinemaResult = await loadMerchants(input.client, mallAgentId, "cinema", atIso);
  if (cinemaResult.error) skipped_notes.push(cinemaResult.error);
  const cinemas = cinemaResult.merchants;
  if (cinemas.length === 0) {
    return {
      requirements: req,
      options: [],
      failure_reason: "商场里没有营业中的影院",
      suggestions: ["换一天"],
      skipped_notes,
    };
  }

  const cinema = cinemas[0]!;
  const cinemaAgentId = parseAgentId(cinema.card_url);
  if (!cinemaAgentId) {
    return {
      requirements: req,
      options: [],
      failure_reason: "无法解析影院 Agent",
      suggestions: [],
      skipped_notes,
    };
  }

  const showtimesRes = await input.client.callSkill(cinemaAgentId, "list_showtimes", {
    date: req.date,
  });
  if (showtimesRes.status !== 200) {
    return {
      requirements: req,
      options: [],
      failure_reason: "查不到场次",
      suggestions: ["换一天看看"],
      skipped_notes,
    };
  }

  let showtimes = ((showtimesRes.body as { showtimes?: Showtime[] }).showtimes ?? []).filter(
    (s) =>
      withinShowWindow(s.starts_at, req.earliest_show_start, req.latest_show_start) &&
      (s.remaining_seats == null || s.remaining_seats >= req.party_size) &&
      Date.parse(s.starts_at) > input.now.getTime() &&
      eveningOk(s.starts_at, req),
  );
  if (req.film_keyword) {
    showtimes = showtimes.filter((s) => s.film_title.includes(req.film_keyword!));
  }

  const seatMaps = await Promise.all(
    showtimes.map(async (show) => {
      const seatMap = await input.client.callSkill(cinemaAgentId, "get_seat_map", {
        showtime_id: show.id,
      });
      return { show, seatMap };
    }),
  );

  const candidates: DatePlanOption[] = [];
  for (const { show, seatMap } of seatMaps) {
    if (seatMap.status !== 200) continue;
    const seats =
      (seatMap.body as { seats?: Array<{ label: string; status: string }> }).seats ?? [];
    const picked = pickContiguousSeats(seats, req.party_size);
    if (!picked) continue;

    const ticketUnit = adultUnitPriceCents(show);
    const ticketTotal = ticketUnit * req.party_size;
    const hasBudget = budgetCents > 0;
    const within = !hasBudget || ticketTotal <= budgetCents;
    const option: DatePlanOption = {
      id: `watch:${show.id}`,
      activities: "watch_only",
      party_size: req.party_size,
      restaurant_agent_id: null,
      restaurant_merchant_id: null,
      restaurant_name: null,
      restaurant_address: null,
      restaurant_floor: null,
      dinner_start: null,
      dinner_end: null,
      menu_per_capita_cents: 0,
      menu_estimate_cents: 0,
      menu_summary: "",
      cinema_agent_id: cinemaAgentId,
      cinema_merchant_id: cinema.id,
      cinema_name: cinema.name,
      cinema_address: cinema.address?.trim() || null,
      cinema_floor: cinema.floor,
      walk_minutes: 0,
      showtime_id: show.id,
      film_title: show.film_title,
      show_format: show.format ?? null,
      show_start: show.starts_at,
      show_end: show.ends_at,
      ticket_unit_cents: ticketUnit,
      ticket_total_cents: ticketTotal,
      seat_labels: picked,
      total_cents: ticketTotal,
      budget_cents: budgetCents,
      within_budget: within,
      over_budget_cents: within || !hasBudget ? 0 : ticketTotal - budgetCents,
      timeline: null,
      summary_lines: [],
      relaxed: input.relaxed ?? null,
      reason_note: null,
    };
    option.summary_lines = buildSummary(option);
    candidates.push(option);
  }

  candidates.sort((a, b) => {
    if (a.within_budget !== b.within_budget) return a.within_budget ? -1 : 1;
    return Date.parse(a.show_start!) - Date.parse(b.show_start!);
  });

  const { selected, onlyOneNote } = diversifyOptions(
    candidates,
    input.maxOptions,
    req.party_size,
    req.avoid_option_ids ?? [],
  );
  if (selected.length === 0) {
    return {
      requirements: req,
      options: [],
      failure_reason: "没有符合开场时间/人数的场次",
      suggestions: ["换一天或换片"],
      skipped_notes,
    };
  }

  return {
    requirements: req,
    options: selected,
    failure_reason: null,
    suggestions: [],
    skipped_notes,
    only_one_note: onlyOneNote,
  };
}

async function tryBuildBoth(input: {
  client: AssistantHttpClient;
  requirements: DateRequirements;
  now: Date;
  maxOptions: number;
  relaxed?: string | null;
}): Promise<PlanFlowResult> {
  const now = input.now;
  const req = input.requirements;
  const budgetCents = Math.round(req.budget_yuan * 100);
  const maxOptions = input.maxOptions;
  const suggestions: string[] = [];
  const skipped_notes: string[] = [];

  const { mallAgentId, failure } = await discoverMall(input.client);
  if (!mallAgentId) {
    return {
      requirements: req,
      options: [],
      failure_reason: failure,
      suggestions: failure === "无法读取平台入口" ? ["确认 API 已启动"] : [],
      skipped_notes,
    };
  }

  const atIso = `${req.date}T18:00:00+08:00`;
  const [restResult, cinemaResult] = await Promise.all([
    loadMerchants(input.client, mallAgentId, "restaurant", atIso),
    loadMerchants(input.client, mallAgentId, "cinema", atIso),
  ]);
  if (restResult.error) skipped_notes.push(restResult.error);
  if (cinemaResult.error) skipped_notes.push(cinemaResult.error);

  let restaurants = restResult.merchants;
  if (req.no_spicy) {
    // 硬过滤：辣店一家都不留，哪怕只剩零家
    const spicy = restaurants.filter((m) => isSpicyMerchant(m));
    restaurants = restaurants.filter((m) => !isSpicyMerchant(m));
    if (spicy.length > 0) {
      skipped_notes.push(
        // 不写店名：被忌口排除的店不进任何给模型 / 用户的文字
        `另有 ${spicy.length} 家偏辣的店按忌口（不吃辣）没排`,
      );
    }
  }

  const cinemas = cinemaResult.merchants;
  if (restaurants.length === 0) {
    return {
      requirements: req,
      options: [],
      failure_reason: req.no_spicy
        ? "按忌口（不吃辣）商场里没有合适的餐厅"
        : "商场里没有营业中的餐厅",
      suggestions: ["换一天或放宽时间"],
      skipped_notes,
    };
  }
  if (cinemas.length === 0) {
    return {
      requirements: req,
      options: [],
      failure_reason: "商场里没有营业中的影院",
      suggestions: ["换一天"],
      skipped_notes,
    };
  }

  const cinema = cinemas[0]!;
  const cinemaAgentId = parseAgentId(cinema.card_url);
  if (!cinemaAgentId) {
    return {
      requirements: req,
      options: [],
      failure_reason: "无法解析影院 Agent",
      suggestions: [],
      skipped_notes,
    };
  }

  const showtimesRes = await input.client.callSkill(cinemaAgentId, "list_showtimes", {
    date: req.date,
  });
  if (showtimesRes.status !== 200) {
    skipped_notes.push("影院场次没查到");
    return {
      requirements: req,
      options: [],
      failure_reason: "查不到场次",
      suggestions: ["换一天看看"],
      skipped_notes,
    };
  }
  let showtimes = ((showtimesRes.body as { showtimes?: Showtime[] }).showtimes ?? []).filter(
    (s) =>
      withinShowWindow(s.starts_at, req.earliest_show_start, req.latest_show_start) &&
      (s.remaining_seats == null || s.remaining_seats >= req.party_size) &&
      Date.parse(s.starts_at) > now.getTime() &&
      eveningOk(s.starts_at, req),
  );
  if (req.film_keyword) {
    const kw = req.film_keyword;
    showtimes = showtimes.filter((s) => s.film_title.includes(kw));
  }

  const nowHm = beijingHm(now);
  const latestAlreadyPassed =
    Boolean(req.latest_show_start) &&
    req.date === beijingYmd(now) &&
    hmToMinutes(nowHm) > hmToMinutes(req.latest_show_start!);

  const eveningAllPassed =
    Boolean(req.evening) &&
    req.date === beijingYmd(now) &&
    showtimes.length === 0 &&
    ((showtimesRes.body as { showtimes?: Showtime[] }).showtimes ?? []).some((s) =>
      eveningOk(s.starts_at, req),
    );

  if (showtimes.length === 0) {
    const reason = latestAlreadyPassed
      ? `现在已经 ${nowHm}，今晚 ${req.latest_show_start} 前开场的场次都开过了`
      : eveningAllPassed
        ? `现在已经 ${nowHm}，今晚剩下的场次都排不上了`
        : "没有符合开场时间/人数的场次";
    return {
      requirements: req,
      options: [],
      failure_reason: reason,
      suggestions: [
        req.latest_show_start
          ? `${req.latest_show_start} 后可能还有场次，可放宽「最晚开场」`
          : "换一天或换片",
      ],
      skipped_notes,
      diagnosis: {
        latest_already_passed: latestAlreadyPassed,
        now_hm: nowHm,
        latest_hm: req.latest_show_start ?? null,
      },
    };
  }

  const bundles = await Promise.all(
    restaurants.map((r) =>
      loadRestaurantBundle(input.client, mallAgentId, cinema, r, req, budgetCents),
    ),
  );

  const usable = bundles.filter((b): b is RestaurantBundle => Boolean(b));
  for (const b of usable) {
    if (b.skipped) skipped_notes.push(b.skipped);
  }

  const seatMaps = await Promise.all(
    showtimes.map(async (show) => {
      const seatMap = await input.client.callSkill(cinemaAgentId, "get_seat_map", {
        showtime_id: show.id,
      });
      return { show, seatMap };
    }),
  );

  const candidates: DatePlanOption[] = [];
  let noSeatCount = 0;
  let noSlotCount = 0;
  let timelineFailCount = 0;

  for (const bundle of usable) {
    if (bundle.slots.length === 0) {
      noSlotCount += 1;
      continue;
    }

    for (const { show, seatMap } of seatMaps) {
      if (seatMap.status !== 200) {
        noSeatCount += 1;
        continue;
      }
      const seats =
        (seatMap.body as { seats?: Array<{ label: string; status: string }> }).seats ?? [];
      const picked = pickContiguousSeats(seats, req.party_size);
      if (!picked) {
        noSeatCount += 1;
        continue;
      }

      let dinnerStart: string | null = null;
      let timeline: DateTimeline | null = null;

      if (req.order === "eat_then_watch") {
        const slotList = [...bundle.slots].sort((a, b) => Date.parse(b) - Date.parse(a));
        for (const slot of slotList) {
          const tl = buildEatThenWatchTimeline({
            dinnerStartIso: slot,
            dinnerMinutes: req.dinner_minutes,
            walkMinutes: bundle.walkMinutes,
            showStartIso: show.starts_at,
            showEndIso: show.ends_at,
          });
          if (tl.ok && Date.parse(slot) > now.getTime() && eveningOk(slot, req)) {
            dinnerStart = slot;
            timeline = tl;
            break;
          }
        }
      } else {
        for (const slot of bundle.slots) {
          const tl = buildWatchThenEatTimeline({
            showStartIso: show.starts_at,
            showEndIso: show.ends_at,
            walkMinutes: bundle.walkMinutes,
            dinnerStartIso: slot,
            dinnerMinutes: req.dinner_minutes,
          });
          if (tl.ok && Date.parse(slot) > now.getTime() && eveningOk(slot, req)) {
            dinnerStart = slot;
            timeline = tl;
            break;
          }
        }
      }

      if (!dinnerStart || !timeline) {
        timelineFailCount += 1;
        continue;
      }

      const ticketUnit = adultUnitPriceCents(show);
      const ticketTotal = ticketUnit * req.party_size;
      const total = bundle.menuEstimateCents + ticketTotal;
      const hasBudget = budgetCents > 0;
      const within = !hasBudget || total <= budgetCents;
      const reasonNote = hasDietaryConstraint(req)
        ? `推荐「${bundle.restaurant.name}」：按忌口（${dietaryLabel(req)}）避开了辣店和犯忌的菜`
        : null;
      const option: DatePlanOption = {
        id: `${bundle.restaurant.id}:${show.id}:${dinnerStart}`,
        activities: "both",
        party_size: req.party_size,
        restaurant_agent_id: bundle.restaurantAgentId,
        restaurant_merchant_id: bundle.restaurant.id,
        restaurant_name: bundle.restaurant.name,
        restaurant_address: bundle.restaurant.address?.trim() || null,
        restaurant_floor: bundle.restaurant.floor,
        dinner_start: dinnerStart,
        dinner_end: timeline.dinnerEndIso,
        menu_per_capita_cents: bundle.perCapitaCents,
        menu_estimate_cents: bundle.menuEstimateCents,
        menu_summary: bundle.menuSummary,
        menu_items: bundle.menuItems,
        menu_highlights: bundle.menuHighlights,
        menu_within_budget: bundle.menuWithinBudget,
        cinema_agent_id: cinemaAgentId,
        cinema_merchant_id: cinema.id,
        cinema_name: cinema.name,
        cinema_address: cinema.address?.trim() || null,
        cinema_floor: cinema.floor,
        walk_minutes: bundle.walkMinutes,
        showtime_id: show.id,
        film_title: show.film_title,
        show_format: show.format ?? null,
        show_start: show.starts_at,
        show_end: show.ends_at,
        ticket_unit_cents: ticketUnit,
        ticket_total_cents: ticketTotal,
        seat_labels: picked,
        total_cents: total,
        budget_cents: budgetCents,
        within_budget: within,
        over_budget_cents: within || !hasBudget ? 0 : total - budgetCents,
        timeline,
        summary_lines: [],
        relaxed: input.relaxed ?? null,
        reason_note: reasonNote,
      };
      option.summary_lines = buildSummary(option);
      candidates.push(option);
    }
  }

  candidates.sort((a, b) => {
    if (a.within_budget !== b.within_budget) return a.within_budget ? -1 : 1;
    return Date.parse(a.show_start!) - Date.parse(b.show_start!);
  });

  const { selected, onlyOneNote } = diversifyOptions(
    candidates,
    maxOptions,
    req.party_size,
    req.avoid_option_ids ?? [],
  );
  if (selected.length === 0) {
    if (noSlotCount > 0) suggestions.push("换一家餐厅或换个时段");
    if (noSeatCount > 0) suggestions.push("换一场电影（连座不足）");
    if (timelineFailCount > 0) suggestions.push("放宽开场时间或改成先看后吃/先吃后看");
    if (suggestions.length === 0) suggestions.push("放宽预算或忌口后再试");
    return {
      requirements: req,
      options: [],
      failure_reason: latestAlreadyPassed
        ? `现在已经 ${nowHm}，今晚 ${req.latest_show_start} 前开场的场次都开过了`
        : "排不出时间对得上的方案",
      suggestions,
      skipped_notes,
      diagnosis: {
        latest_already_passed: latestAlreadyPassed,
        now_hm: nowHm,
        latest_hm: req.latest_show_start ?? null,
      },
    };
  }

  return {
    requirements: req,
    options: selected,
    failure_reason: null,
    suggestions: [],
    skipped_notes,
    only_one_note: onlyOneNote,
  };
}

async function tryBuildOptions(input: {
  client: AssistantHttpClient;
  requirements: DateRequirements;
  now: Date;
  maxOptions: number;
  relaxed?: string | null;
}): Promise<PlanFlowResult> {
  const activities = input.requirements.activities ?? "both";
  if (activities === "eat_only") {
    return tryBuildEatOnly(input);
  }
  if (activities === "watch_only") {
    return tryBuildWatchOnly(input);
  }
  return tryBuildBoth(input);
}

export async function buildDatePlans(input: {
  client: AssistantHttpClient;
  requirements: DateRequirements;
  now?: Date;
  maxOptions?: number;
}): Promise<PlanFlowResult> {
  return tryBuildOptions({
    client: input.client,
    requirements: input.requirements,
    now: input.now ?? new Date(),
    maxOptions: input.maxOptions ?? 3,
  });
}

/**
 * 原条件排不出时：同时尝试「今晚更晚」与「明天同一要求」。
 * 两条都通：各取 1 套并标明日期；只通一条：最多给 3 套，绝不说「两条路」。
 * 只吃饭 / 只看电影不走双路影院逻辑。
 */
export async function buildDatePlansWithAlternatives(input: {
  client: AssistantHttpClient;
  requirements: DateRequirements;
  now?: Date;
}): Promise<{
  primary: PlanFlowResult;
  paths: Array<{ label: string; relaxed: string; result: PlanFlowResult }>;
  reply_prefix: string;
}> {
  const now = input.now ?? new Date();
  const today = beijingYmd(now);
  const tomorrowYmd = addBeijingDays(today, 1);
  const tomorrowLabel = formatChineseDateLabel(tomorrowYmd);
  const todayLabel = formatChineseDateLabel(today);
  const primary = await buildDatePlans({
    client: input.client,
    requirements: input.requirements,
    now,
    maxOptions: 3,
  });

  if (primary.options.length > 0) {
    return { primary, paths: [], reply_prefix: "" };
  }

  if (input.requirements.activities === "eat_only") {
    const tomorrow: DateRequirements = {
      ...input.requirements,
      date: tomorrowYmd,
    };
    const pathTomorrow = await tryBuildOptions({
      client: input.client,
      requirements: tomorrow,
      now,
      maxOptions: 3,
      relaxed: `改到 ${tomorrowLabel}`,
    });
    if (pathTomorrow.options.length > 0) {
      return {
        primary,
        paths: [
          {
            label: `${tomorrowLabel} 用餐`,
            relaxed: `改到 ${tomorrowLabel}`,
            result: pathTomorrow,
          },
        ],
        reply_prefix: primary.failure_reason
          ? `今晚来不及了。${primary.failure_reason}。改到 ${tomorrowLabel}。`
          : `今晚来不及了。改到 ${tomorrowLabel}。`,
      };
    }
    return { primary, paths: [], reply_prefix: "" };
  }

  if (input.requirements.activities === "watch_only") {
    const tonightLater: DateRequirements = {
      ...input.requirements,
      date: today,
      latest_show_start: null,
      earliest_show_start:
        input.requirements.earliest_show_start ??
        input.requirements.latest_show_start ??
        null,
    };
    const pathTonight = await tryBuildOptions({
      client: input.client,
      requirements: tonightLater,
      now,
      maxOptions: 3,
      relaxed: "今晚更晚的场次（不再要求最晚开场）",
    });
    const paths: Array<{ label: string; relaxed: string; result: PlanFlowResult }> = [];
    if (pathTonight.options.length > 0) {
      paths.push({
        label: `今晚（${todayLabel}）更晚的场次`,
        relaxed: "保住今晚，放宽开场时间",
        result: pathTonight,
      });
    }
    const tomorrow: DateRequirements = {
      ...input.requirements,
      date: tomorrowYmd,
    };
    const pathTomorrow = await tryBuildOptions({
      client: input.client,
      requirements: tomorrow,
      now,
      maxOptions: 3,
      relaxed: `改到 ${tomorrowLabel}，保留原来的开场时间要求`,
    });
    if (pathTomorrow.options.length > 0) {
      paths.push({
        label: `${tomorrowLabel} 同一时间要求的场次`,
        relaxed: `保住开场时间要求，改到 ${tomorrowLabel}`,
        result: pathTomorrow,
      });
    }
    if (paths.length >= 2) {
      for (const path of paths) {
        path.result = { ...path.result, options: path.result.options.slice(0, 1) };
      }
    }
    let reply_prefix = "";
    if (paths.length === 1 && paths[0]!.label.includes(tomorrowLabel)) {
      const why = primary.failure_reason ? `${primary.failure_reason}。` : "";
      reply_prefix = `今晚来不及了。${why}改到 ${tomorrowLabel}。`;
    } else if (paths.length === 1) {
      reply_prefix = `今晚来不及了按原条件排；先给你${paths[0]!.label}。`;
    } else if (primary.failure_reason) {
      reply_prefix = `${primary.failure_reason}。`;
    }
    return { primary, paths, reply_prefix };
  }

  const paths: Array<{ label: string; relaxed: string; result: PlanFlowResult }> = [];
  const nowHm = beijingHm(now);
  const latestPassed = Boolean(primary.diagnosis?.latest_already_passed);

  const tonightLater: DateRequirements = {
    ...input.requirements,
    date: today,
    latest_show_start: null,
    earliest_show_start:
      input.requirements.earliest_show_start ??
      input.requirements.latest_show_start ??
      null,
  };
  const pathTonight = await tryBuildOptions({
    client: input.client,
    requirements: tonightLater,
    now,
    maxOptions: 3,
    relaxed: "今晚更晚的场次（不再要求最晚开场）",
  });
  if (pathTonight.options.length > 0) {
    paths.push({
      label: `今晚（${todayLabel}）更晚的场次`,
      relaxed: "保住今晚，放宽开场时间",
      result: pathTonight,
    });
  }

  const tomorrow: DateRequirements = {
    ...input.requirements,
    date: tomorrowYmd,
  };
  const pathTomorrow = await tryBuildOptions({
    client: input.client,
    requirements: tomorrow,
    now,
    maxOptions: 3,
    relaxed: `改到 ${tomorrowLabel}，保留原来的开场时间要求`,
  });
  if (pathTomorrow.options.length > 0) {
    paths.push({
      label: `${tomorrowLabel} 同一时间要求的场次`,
      relaxed: `保住开场时间要求，改到 ${tomorrowLabel}`,
      result: pathTomorrow,
    });
  }

  let reply_prefix = "";
  if (latestPassed && input.requirements.latest_show_start) {
    reply_prefix = `现在已经 ${nowHm}，今晚 ${input.requirements.latest_show_start} 前开场的场次都开过了。今晚来不及了。`;
  } else if (primary.failure_reason) {
    reply_prefix = `${primary.failure_reason}。`;
  }

  if (paths.length === 0) {
    const tomorrowLoose: DateRequirements = {
      ...input.requirements,
      date: tomorrowYmd,
      latest_show_start: null,
    };
    const loose = await tryBuildOptions({
      client: input.client,
      requirements: tomorrowLoose,
      now,
      maxOptions: 3,
      relaxed: `${tomorrowLabel} 并放宽开场时间`,
    });
    if (loose.options.length > 0) {
      paths.push({
        label: `${tomorrowLabel} 更灵活的场次`,
        relaxed: `改到 ${tomorrowLabel} 并放宽开场`,
        result: loose,
      });
      reply_prefix = `今晚来不及了。改到 ${tomorrowLabel}。`;
    } else if (pathTonight.failure_reason?.includes("餐厅") || pathTomorrow.failure_reason) {
      reply_prefix +=
        pathTonight.options.length === 0 && pathTonight.failure_reason
          ? `今晚这条路也不行：${pathTonight.failure_reason}。`
          : "";
    }
  } else if (paths.length >= 2) {
    for (const path of paths) {
      path.result = { ...path.result, options: path.result.options.slice(0, 1) };
    }
  } else if (paths.length === 1) {
    const only = paths[0]!;
    if (only.label.includes(tomorrowLabel)) {
      reply_prefix = `今晚来不及了。改到 ${tomorrowLabel}。`;
    } else {
      reply_prefix = (reply_prefix || "今晚来不及了。").trim();
      if (!reply_prefix.endsWith("。")) reply_prefix += "。";
      reply_prefix += `先给你${only.label}。`;
    }
  }

  return { primary, paths, reply_prefix };
}

/** 把方案格式化成对话回复（时间价格一律用代码字段） */
export function formatPlansForReply(result: PlanFlowResult): string {
  const skippedNotes = result.skipped_notes ?? [];
  if (result.options.length === 0) {
    const tips =
      result.suggestions.length > 0
        ? `\n建议：${result.suggestions.join("；")}`
        : "";
    const skipped =
      skippedNotes.length > 0 ? `\n（${skippedNotes.slice(0, 3).join("；")}）` : "";
    return `没能排出合适方案：${result.failure_reason ?? "未知原因"}。${tips}${skipped}`;
  }
  const blocks = result.options.map((opt, index) => {
    const budgetTag =
      opt.budget_cents <= 0
        ? "未比对预算"
        : opt.within_budget
          ? "在预算内"
          : `超出 ¥${formatYuanFromCents(opt.over_budget_cents)}`;
    return [
      `方案 ${index + 1}（${budgetTag}）`,
      ...opt.summary_lines.map((line) => `· ${line}`),
    ].join("\n");
  });
  const skipped =
    skippedNotes.length > 0 ? `\n\n另：${skippedNotes.slice(0, 3).join("；")}` : "";
  const onlyOne =
    result.only_one_note &&
    (result.options.length === 1 || result.only_one_note.startsWith("合适的餐厅只有"))
      ? `\n\n（${result.only_one_note}）`
      : "";
  return `先说结论：下面${result.options.length > 1 ? `这 ${result.options.length} 套` : "这套"}方案可以直接选，时间和价格以店家报价为准。\n\n${blocks.join("\n\n")}${onlyOne}${skipped}`;
}

/** 替代方案回复：有几条路就说几条；只有一条时绝不说「两条路」 */
export function formatAlternativePathsForReply(input: {
  reply_prefix: string;
  paths: Array<{ label: string; relaxed: string; result: PlanFlowResult }>;
  primary: PlanFlowResult;
}): string {
  if (input.paths.length === 0) {
    return formatPlansForReply(input.primary);
  }
  const parts: string[] = [];
  if (input.reply_prefix) parts.push(input.reply_prefix.trim());

  if (input.paths.length === 1) {
    const path = input.paths[0]!;
    const opts = path.result.options;
    if (opts.length === 0) {
      return formatPlansForReply(input.primary);
    }
    parts.push(
      opts.length === 1
        ? `按${path.label}，给你这一套：`
        : `按${path.label}，给你这几套：`,
    );
    for (let i = 0; i < opts.length; i++) {
      const opt = opts[i]!;
      const budgetTag =
        opt.budget_cents <= 0
          ? "未比对预算"
          : opt.within_budget
            ? "在预算内"
            : `超出 ¥${formatYuanFromCents(opt.over_budget_cents)}`;
      parts.push("");
      parts.push(`方案 ${i + 1}（${budgetTag}）`);
      parts.push(...opt.summary_lines.map((line) => `· ${line}`));
    }
  } else {
    const countWord =
      input.paths.length === 2 ? "两" : input.paths.length === 3 ? "三" : "几";
    parts.push(`我同时给你${countWord}条路，你挑一条：`);
    for (const path of input.paths) {
      const opt = path.result.options[0];
      if (!opt) continue;
      parts.push("");
      parts.push(`【${path.label}】（${path.relaxed}）`);
      parts.push(...opt.summary_lines.map((line) => `· ${line}`));
    }
  }

  const skipped = input.paths.flatMap((p) => p.result.skipped_notes ?? []);
  if (skipped.length > 0) {
    parts.push("");
    parts.push(`另：${skipped.slice(0, 2).join("；")}`);
  }
  return parts.join("\n");
}

/** 只读列出场次 */
export function formatShowtimesList(input: {
  date: string;
  earliest?: string | null;
  showtimes: Array<{
    film_title: string;
    starts_at: string;
    ends_at?: string;
    format?: string | null;
    price_cents?: number;
    prices_by_ticket_type?: { adult?: number };
    hall_name?: string;
  }>;
}): string {
  if (input.showtimes.length === 0) {
    return `${input.date}${input.earliest ? ` ${input.earliest} 后` : ""}没有可订场次。要不要换个时间帮你排方案？`;
  }
  const lines = input.showtimes.map((s) => {
    const hm = beijingHmLabel(s.starts_at);
    const price =
      s.price_cents != null || s.prices_by_ticket_type?.adult != null
        ? `，票价约 ¥${formatYuanFromCents(adultUnitPriceCents(s))}`
        : "";
    const hall = s.hall_name ? `，${s.hall_name}` : "";
    const fmt = s.format ? `（${s.format}）` : "";
    return `· ${hm} 《${s.film_title}》${fmt}${hall}${price}`;
  });
  return `${input.date}${input.earliest ? ` ${input.earliest} 后` : ""}的场次：\n${lines.join("\n")}\n\n要不要按其中一场帮你排吃饭+电影方案？`;
}
