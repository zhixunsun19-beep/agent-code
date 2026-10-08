/**
 * 约会方案编排（C21b / C21f / C21g）：经 HTTP 查商场/餐厅/影院，代码排时间算钱。
 * C21g：按「只吃饭 / 只看电影 / 都要」组方案；人数进空位与算价；三套尽量换店或时段。
 */

import { addBeijingDays, beijingHm, beijingYmd } from "../beijing-time";
import type { AssistantHttpClient } from "./http-client";
import type { DateActivities, DateRequirements } from "./requirements";
import {
  buildEatThenWatchTimeline,
  buildWatchThenEatTimeline,
  formatYuanFromCents,
  hmToMinutes,
  pickContiguousSeats,
  withinShowWindow,
  type DateTimeline,
} from "./schedule";

export type DatePlanOption = {
  id: string;
  activities: DateActivities;
  party_size: number;
  restaurant_agent_id: string | null;
  restaurant_merchant_id: string | null;
  restaurant_name: string | null;
  restaurant_floor: number | null;
  dinner_start: string | null;
  dinner_end: string | null;
  /** 人均（分） */
  menu_per_capita_cents: number;
  menu_estimate_cents: number;
  /** 展示用：人均×人数 + 参考菜名（不带 ×1） */
  menu_summary: string;
  cinema_agent_id: string | null;
  cinema_merchant_id: string | null;
  cinema_name: string | null;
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
};

type Showtime = {
  id: string;
  film_title: string;
  format?: string;
  starts_at: string;
  ends_at: string;
  price_cents: number;
  remaining_seats?: number;
};

function parseAgentId(cardUrl: string): string | null {
  const match = cardUrl.match(/\/api\/agents\/([^/]+)\/card/);
  return match?.[1] ?? null;
}

function beijingHmLabel(iso: string): string {
  const ms = Date.parse(iso) + 8 * 60 * 60 * 1000;
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/** 忌口：标签或店名含辣/川 → 跳过 */
export function isSpicyMerchant(merchant: { name: string; tags?: string[] }): boolean {
  const tags = merchant.tags ?? [];
  if (tags.some((t) => /辣|川菜|川味/.test(t))) return true;
  if (/川味|麻辣|火锅|香辣/.test(merchant.name)) return true;
  return false;
}

function buildSummary(option: DatePlanOption): string[] {
  const budgetLine =
    option.budget_cents <= 0
      ? `总价约 ${formatYuanFromCents(option.total_cents)} 元（未设预算，未做比对）`
      : option.within_budget
        ? `总价约 ${formatYuanFromCents(option.total_cents)} 元，在预算内`
        : `总价约 ${formatYuanFromCents(option.total_cents)} 元，超出预算 ${formatYuanFromCents(option.over_budget_cents)} 元`;

  const lines: string[] = [];

  if (option.activities !== "watch_only" && option.dinner_start && option.restaurant_name) {
    const floor =
      option.restaurant_floor != null ? `${option.restaurant_floor} 楼` : "商场内";
    lines.push(
      `${beijingHmLabel(option.dinner_start)} 到「${option.restaurant_name}」（${floor}）吃饭，${option.menu_summary}`,
    );
  }

  if (option.activities === "both" && option.timeline && option.show_start && option.show_end) {
    if (option.timeline.order === "eat_then_watch") {
      lines.push(
        `${beijingHmLabel(option.timeline.leaveAtIso)} 出发，步行约 ${option.walk_minutes} 分钟到影院`,
      );
      lines.push(
        `${beijingHmLabel(option.show_start)}–${beijingHmLabel(option.show_end)} 看《${option.film_title}》${option.show_format ? `（${option.show_format}）` : ""}，单价 ${formatYuanFromCents(option.ticket_unit_cents)} 元 × ${option.party_size} 人 ≈ ${formatYuanFromCents(option.ticket_total_cents)} 元`,
      );
    } else {
      const cinemaFloor =
        option.cinema_floor != null ? `${option.cinema_floor} 楼` : "商场内";
      lines.unshift(
        `${beijingHmLabel(option.show_start)}–${beijingHmLabel(option.show_end)} 在「${option.cinema_name}」（${cinemaFloor}）看《${option.film_title}》，单价 ${formatYuanFromCents(option.ticket_unit_cents)} 元 × ${option.party_size} 人 ≈ ${formatYuanFromCents(option.ticket_total_cents)} 元`,
      );
      lines.splice(
        1,
        0,
        `${beijingHmLabel(option.timeline.leaveAtIso)} 出发，步行约 ${option.walk_minutes} 分钟到餐厅`,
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
    lines.push(
      `${beijingHmLabel(option.show_start)}–${beijingHmLabel(option.show_end)} 在「${option.cinema_name}」（${cinemaFloor}）看《${option.film_title}》，单价 ${formatYuanFromCents(option.ticket_unit_cents)} 元 × ${option.party_size} 人 ≈ ${formatYuanFromCents(option.ticket_total_cents)} 元`,
    );
  }

  lines.push(budgetLine);
  if (option.reason_note) lines.push(option.reason_note);
  if (option.relaxed) lines.push(`（已放宽：${option.relaxed}）`);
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

type RestaurantBundle = {
  restaurant: Merchant;
  restaurantAgentId: string;
  slots: string[];
  perCapitaCents: number;
  menuEstimateCents: number;
  menuSummary: string;
  walkMinutes: number;
  skipped?: string;
};

/** 以 2 人一桌估人均，再 × 实际人数；菜名作参考不带 ×1 */
function buildMenuPricing(
  recommendBody: {
    items?: Array<{ name: string; quantity?: number }>;
    total_cents?: number;
  } | null,
  partySize: number,
): { perCapitaCents: number; menuEstimateCents: number; menuSummary: string } {
  const baselineParty = 2;
  const total = Number(recommendBody?.total_cents ?? 0);
  const perCapitaCents =
    total > 0 ? Math.round(total / baselineParty) : 0;
  const menuEstimateCents = perCapitaCents * partySize;
  const names = (recommendBody?.items ?? [])
    .map((i) => i.name)
    .filter(Boolean)
    .slice(0, 5);
  const pricePart =
    perCapitaCents > 0
      ? `人均约 ${formatYuanFromCents(perCapitaCents)} 元 × ${partySize} 人 ≈ ${formatYuanFromCents(menuEstimateCents)} 元`
      : "按店内推荐估价";
  const menuSummary =
    names.length > 0 ? `${pricePart}（参考：${names.join("、")}）` : pricePart;
  return { perCapitaCents, menuEstimateCents, menuSummary };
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
    // 用 2 人一桌估人均，避免推荐清单仍按「每样 ×1」低估大桌
    client.callSkill(restaurantAgentId, "recommend_items", {
      party_size: 2,
      ...(budgetCents > 0
        ? { budget_cents: Math.round(budgetCents / Math.max(req.party_size, 1)) * 2 }
        : {}),
      constraints: {
        ...(req.no_spicy ? { no_spicy: true } : {}),
        ...(req.vegetarian ? { vegetarian: true } : {}),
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

  if (!avail || avail.status !== 200) {
    return {
      restaurant,
      restaurantAgentId,
      slots: [],
      perCapitaCents: 0,
      menuEstimateCents: 0,
      menuSummary: "",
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
      perCapitaCents: 0,
      menuEstimateCents: 0,
      menuSummary: "",
      walkMinutes: 3,
      skipped: `「${restaurant.name}」${req.date} 坐不下 ${req.party_size} 人`,
    };
  }

  const pricing = buildMenuPricing(
    recommend && recommend.status === 200
      ? (recommend.body as {
          items?: Array<{ name: string; quantity?: number }>;
          total_cents?: number;
        })
      : null,
    req.party_size,
  );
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
    walkMinutes,
  };
}

/** 三套方案尽量换店，店不够再换时段；去重键 */
function diversifyOptions(
  options: DatePlanOption[],
  maxOptions: number,
): { selected: DatePlanOption[]; onlyOneNote: string | null } {
  if (options.length === 0) return { selected: [], onlyOneNote: null };

  const selected: DatePlanOption[] = [];
  const usedRestaurants = new Set<string>();
  const usedCombo = new Set<string>();

  const comboKey = (o: DatePlanOption) =>
    `${o.restaurant_merchant_id ?? "none"}|${o.dinner_start ?? "none"}|${o.showtime_id ?? "none"}`;

  // 先按店去重
  for (const opt of options) {
    if (selected.length >= maxOptions) break;
    const restKey = opt.restaurant_merchant_id ?? opt.cinema_merchant_id ?? opt.id;
    if (usedRestaurants.has(restKey)) continue;
    usedRestaurants.add(restKey);
    usedCombo.add(comboKey(opt));
    selected.push(opt);
  }

  // 店不够再换时段（不同 dinner_start / showtime）
  for (const opt of options) {
    if (selected.length >= maxOptions) break;
    const key = comboKey(opt);
    if (usedCombo.has(key)) continue;
    // 同一店不同时段可以
    const sameRestSameTime = selected.some(
      (s) =>
        s.restaurant_merchant_id === opt.restaurant_merchant_id &&
        s.dinner_start === opt.dinner_start &&
        s.showtime_id === opt.showtime_id,
    );
    if (sameRestSameTime) continue;
    usedCombo.add(key);
    selected.push(opt);
  }

  const uniqueCombos = new Set(options.map(comboKey));
  const onlyOneNote =
    selected.length === 1 && uniqueCombos.size === 1
      ? "只有这一家合适"
      : null;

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
    const filtered = restaurants.filter((m) => !isSpicyMerchant(m));
    if (filtered.length > 0) restaurants = filtered;
  }
  if (restaurants.length === 0) {
    return {
      requirements: req,
      options: [],
      failure_reason: "商场里没有营业中的餐厅",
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
      .filter((s) => Date.parse(s) > input.now.getTime())
      .sort((a, b) => Date.parse(a) - Date.parse(b));

    for (const slot of futureSlots) {
      const dinnerEnd = new Date(
        Date.parse(slot) + req.dinner_minutes * 60_000,
      ).toISOString();
      const hasBudget = budgetCents > 0;
      const total = bundle.menuEstimateCents;
      const within = !hasBudget || total <= budgetCents;
      const hm = beijingHmLabel(slot);
      const option: DatePlanOption = {
        id: `${bundle.restaurant.id}:eat:${slot}`,
        activities: "eat_only",
        party_size: req.party_size,
        restaurant_agent_id: bundle.restaurantAgentId,
        restaurant_merchant_id: bundle.restaurant.id,
        restaurant_name: bundle.restaurant.name,
        restaurant_floor: bundle.restaurant.floor,
        dinner_start: slot,
        dinner_end: dinnerEnd,
        menu_per_capita_cents: bundle.perCapitaCents,
        menu_estimate_cents: bundle.menuEstimateCents,
        menu_summary: bundle.menuSummary,
        cinema_agent_id: null,
        cinema_merchant_id: null,
        cinema_name: null,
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
        reason_note: req.no_spicy
          ? `推荐「${bundle.restaurant.name}」：避开偏辣的店（你说了不吃辣）`
          : null,
      };
      // 坐不下特定时段的说明已在 slots 为空时写入；此处标记常用晚餐点
      void hm;
      option.summary_lines = buildSummary(option);
      candidates.push(option);
    }
  }

  candidates.sort((a, b) => {
    if (a.within_budget !== b.within_budget) return a.within_budget ? -1 : 1;
    return Date.parse(a.dinner_start!) - Date.parse(b.dinner_start!);
  });

  const { selected, onlyOneNote } = diversifyOptions(candidates, input.maxOptions);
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
      Date.parse(s.starts_at) > input.now.getTime(),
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

    const ticketUnit = Number(show.price_cents ?? 0);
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
      restaurant_floor: null,
      dinner_start: null,
      dinner_end: null,
      menu_per_capita_cents: 0,
      menu_estimate_cents: 0,
      menu_summary: "",
      cinema_agent_id: cinemaAgentId,
      cinema_merchant_id: cinema.id,
      cinema_name: cinema.name,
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

  const { selected, onlyOneNote } = diversifyOptions(candidates, input.maxOptions);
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
    const filtered = restaurants.filter((m) => !isSpicyMerchant(m));
    if (filtered.length > 0) restaurants = filtered;
  }

  const cinemas = cinemaResult.merchants;
  if (restaurants.length === 0) {
    return {
      requirements: req,
      options: [],
      failure_reason: "商场里没有营业中的餐厅",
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
      (s.remaining_seats == null || s.remaining_seats >= req.party_size),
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

  if (showtimes.length === 0) {
    const reason = latestAlreadyPassed
      ? `现在已经 ${nowHm}，今晚 ${req.latest_show_start} 前开场的场次都开过了`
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
          if (tl.ok && Date.parse(slot) > now.getTime()) {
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
          if (tl.ok && Date.parse(slot) > now.getTime()) {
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

      const ticketUnit = Number(show.price_cents ?? 0);
      const ticketTotal = ticketUnit * req.party_size;
      const total = bundle.menuEstimateCents + ticketTotal;
      const hasBudget = budgetCents > 0;
      const within = !hasBudget || total <= budgetCents;
      const reasonNote = req.no_spicy
        ? `推荐「${bundle.restaurant.name}」：避开偏辣的店（你说了不吃辣）`
        : null;
      const option: DatePlanOption = {
        id: `${bundle.restaurant.id}:${show.id}:${dinnerStart}`,
        activities: "both",
        party_size: req.party_size,
        restaurant_agent_id: bundle.restaurantAgentId,
        restaurant_merchant_id: bundle.restaurant.id,
        restaurant_name: bundle.restaurant.name,
        restaurant_floor: bundle.restaurant.floor,
        dinner_start: dinnerStart,
        dinner_end: timeline.dinnerEndIso,
        menu_per_capita_cents: bundle.perCapitaCents,
        menu_estimate_cents: bundle.menuEstimateCents,
        menu_summary: bundle.menuSummary,
        cinema_agent_id: cinemaAgentId,
        cinema_merchant_id: cinema.id,
        cinema_name: cinema.name,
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

  const { selected, onlyOneNote } = diversifyOptions(candidates, maxOptions);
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
 * 原条件排不出时：同时尝试「今晚更晚」与「明天同一要求」，各取 1 套。
 * 顺序兜底：换场次 → 换餐厅（已在单次编排里）→ 明天。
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
    // 只吃饭：试明天
    const tomorrow: DateRequirements = {
      ...input.requirements,
      date: addBeijingDays(beijingYmd(now), 1),
    };
    const pathTomorrow = await tryBuildOptions({
      client: input.client,
      requirements: tomorrow,
      now,
      maxOptions: 1,
      relaxed: "改到明天",
    });
    if (pathTomorrow.options.length > 0) {
      return {
        primary,
        paths: [
          {
            label: "路二：明天用餐",
            relaxed: "改到明天",
            result: pathTomorrow,
          },
        ],
        reply_prefix: primary.failure_reason ? `${primary.failure_reason}。` : "",
      };
    }
    return { primary, paths: [], reply_prefix: "" };
  }

  if (input.requirements.activities === "watch_only") {
    const tonightLater: DateRequirements = {
      ...input.requirements,
      date: beijingYmd(now),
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
      maxOptions: 1,
      relaxed: "今晚更晚的场次（不再要求最晚开场）",
    });
    const paths: Array<{ label: string; relaxed: string; result: PlanFlowResult }> = [];
    if (pathTonight.options.length > 0) {
      paths.push({
        label: "路一：今晚更晚的场次",
        relaxed: "保住今晚，放宽开场时间",
        result: pathTonight,
      });
    }
    const tomorrow: DateRequirements = {
      ...input.requirements,
      date: addBeijingDays(beijingYmd(now), 1),
    };
    const pathTomorrow = await tryBuildOptions({
      client: input.client,
      requirements: tomorrow,
      now,
      maxOptions: 1,
      relaxed: "改到明天，保留原来的开场时间要求",
    });
    if (pathTomorrow.options.length > 0) {
      paths.push({
        label: "路二：明天同一时间要求的场次",
        relaxed: "保住开场时间要求，改到明天",
        result: pathTomorrow,
      });
    }
    return {
      primary,
      paths,
      reply_prefix: primary.failure_reason ? `${primary.failure_reason}。` : "",
    };
  }

  const paths: Array<{ label: string; relaxed: string; result: PlanFlowResult }> = [];
  const nowHm = beijingHm(now);
  const latestPassed = Boolean(primary.diagnosis?.latest_already_passed);

  const tonightLater: DateRequirements = {
    ...input.requirements,
    date: beijingYmd(now),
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
    maxOptions: 1,
    relaxed: "今晚更晚的场次（不再要求最晚开场）",
  });
  if (pathTonight.options.length > 0) {
    paths.push({
      label: "路一：今晚更晚的场次",
      relaxed: "保住今晚，放宽开场时间",
      result: pathTonight,
    });
  }

  const tomorrow: DateRequirements = {
    ...input.requirements,
    date: addBeijingDays(beijingYmd(now), 1),
  };
  const pathTomorrow = await tryBuildOptions({
    client: input.client,
    requirements: tomorrow,
    now,
    maxOptions: 1,
    relaxed: "改到明天，保留原来的开场时间要求",
  });
  if (pathTomorrow.options.length > 0) {
    paths.push({
      label: "路二：明天同一时间要求的场次",
      relaxed: "保住开场时间要求，改到明天",
      result: pathTomorrow,
    });
  }

  let reply_prefix = "";
  if (latestPassed && input.requirements.latest_show_start) {
    reply_prefix = `现在已经 ${nowHm}，今晚 ${input.requirements.latest_show_start} 前开场的场次都开过了。`;
  } else if (primary.failure_reason) {
    reply_prefix = `${primary.failure_reason}。`;
  }

  if (paths.length === 0) {
    const tomorrowLoose: DateRequirements = {
      ...input.requirements,
      date: addBeijingDays(beijingYmd(now), 1),
      latest_show_start: null,
    };
    const loose = await tryBuildOptions({
      client: input.client,
      requirements: tomorrowLoose,
      now,
      maxOptions: 1,
      relaxed: "明天并放宽开场时间",
    });
    if (loose.options.length > 0) {
      paths.push({
        label: "备选：明天更灵活的场次",
        relaxed: "改到明天并放宽开场",
        result: loose,
      });
    } else if (pathTonight.failure_reason?.includes("餐厅") || pathTomorrow.failure_reason) {
      reply_prefix +=
        pathTonight.options.length === 0 && pathTonight.failure_reason
          ? `今晚这条路也不行：${pathTonight.failure_reason}。`
          : "";
    }
  } else if (paths.length === 1) {
    const missing = paths[0]!.label.startsWith("路一")
      ? "明天那条路暂时排不出"
      : "今晚更晚的场次暂时排不出";
    reply_prefix += `${missing}，先给你能排的那条。`;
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
          : `超出 ${formatYuanFromCents(opt.over_budget_cents)} 元`;
    return [
      `方案 ${index + 1}（${budgetTag}）`,
      ...opt.summary_lines.map((line) => `· ${line}`),
    ].join("\n");
  });
  const skipped =
    skippedNotes.length > 0 ? `\n\n另：${skippedNotes.slice(0, 3).join("；")}` : "";
  const onlyOne =
    result.only_one_note && result.options.length === 1
      ? `\n\n（${result.only_one_note}）`
      : "";
  return `先说结论：下面几套方案可以直接选。时间和价格都按公开接口查完、用代码算好了。\n\n${blocks.join("\n\n")}${onlyOne}${skipped}`;
}

/** 双路方案回复 */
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
  parts.push("我同时给你两条路，你挑一条：");
  for (const path of input.paths) {
    const opt = path.result.options[0];
    if (!opt) continue;
    parts.push("");
    parts.push(`【${path.label}】（${path.relaxed}）`);
    parts.push(...opt.summary_lines.map((line) => `· ${line}`));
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
    hall_name?: string;
  }>;
}): string {
  if (input.showtimes.length === 0) {
    return `${input.date}${input.earliest ? ` ${input.earliest} 后` : ""}没有可订场次。要不要换个时间帮你排方案？`;
  }
  const lines = input.showtimes.map((s) => {
    const hm = beijingHmLabel(s.starts_at);
    const price =
      s.price_cents != null ? `，票价约 ${formatYuanFromCents(s.price_cents)} 元` : "";
    const hall = s.hall_name ? `，${s.hall_name}` : "";
    const fmt = s.format ? `（${s.format}）` : "";
    return `· ${hm} 《${s.film_title}》${fmt}${hall}${price}`;
  });
  return `${input.date}${input.earliest ? ` ${input.earliest} 后` : ""}的场次：\n${lines.join("\n")}\n\n要不要按其中一场帮你排吃饭+电影方案？`;
}
