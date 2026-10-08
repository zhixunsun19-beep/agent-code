/**
 * 约会方案编排（C21b）：经 HTTP 查商场/餐厅/影院，代码排时间算钱。
 */

import type { AssistantHttpClient } from "./http-client";
import type { DateRequirements } from "./requirements";
import {
  buildEatThenWatchTimeline,
  buildWatchThenEatTimeline,
  formatYuanFromCents,
  pickContiguousSeats,
  withinShowWindow,
  type DateTimeline,
} from "./schedule";

export type DatePlanOption = {
  id: string;
  restaurant_agent_id: string;
  restaurant_merchant_id: string;
  restaurant_name: string;
  restaurant_floor: number | null;
  dinner_start: string;
  dinner_end: string;
  menu_estimate_cents: number;
  menu_summary: string;
  cinema_agent_id: string;
  cinema_merchant_id: string;
  cinema_name: string;
  cinema_floor: number | null;
  walk_minutes: number;
  showtime_id: string;
  film_title: string;
  show_format: string | null;
  show_start: string;
  show_end: string;
  ticket_unit_cents: number;
  ticket_total_cents: number;
  seat_labels: string[];
  total_cents: number;
  budget_cents: number;
  within_budget: boolean;
  over_budget_cents: number;
  timeline: DateTimeline;
  /** 界面展示用大白话摘要（代码生成，不采用模型编造的时间价格） */
  summary_lines: string[];
};

export type PlanFlowResult = {
  requirements: DateRequirements;
  options: DatePlanOption[];
  failure_reason: string | null;
  suggestions: string[];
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

function buildSummary(option: DatePlanOption): string[] {
  const floor =
    option.restaurant_floor != null ? `${option.restaurant_floor} 楼` : "商场内";
  const cinemaFloor =
    option.cinema_floor != null ? `${option.cinema_floor} 楼` : "商场内";
  const budgetLine = option.within_budget
    ? `总价约 ${formatYuanFromCents(option.total_cents)} 元，在预算内`
    : `总价约 ${formatYuanFromCents(option.total_cents)} 元，超出预算 ${formatYuanFromCents(option.over_budget_cents)} 元`;

  if (option.timeline.order === "eat_then_watch") {
    return [
      `${beijingHmLabel(option.dinner_start)} 到「${option.restaurant_name}」（${floor}）吃饭，大概 ${option.menu_summary}，约 ${formatYuanFromCents(option.menu_estimate_cents)} 元`,
      `${beijingHmLabel(option.timeline.leaveAtIso)} 出发，步行约 ${option.walk_minutes} 分钟到影院`,
      `${beijingHmLabel(option.show_start)}–${beijingHmLabel(option.show_end)} 看《${option.film_title}》${option.show_format ? `（${option.show_format}）` : ""}，票价约 ${formatYuanFromCents(option.ticket_total_cents)} 元`,
      budgetLine,
    ];
  }
  return [
    `${beijingHmLabel(option.show_start)}–${beijingHmLabel(option.show_end)} 在「${option.cinema_name}」（${cinemaFloor}）看《${option.film_title}》，票价约 ${formatYuanFromCents(option.ticket_total_cents)} 元`,
    `${beijingHmLabel(option.timeline.leaveAtIso)} 出发，步行约 ${option.walk_minutes} 分钟到餐厅`,
    `${beijingHmLabel(option.dinner_start)} 到「${option.restaurant_name}」吃饭，大概 ${option.menu_summary}，约 ${formatYuanFromCents(option.menu_estimate_cents)} 元`,
    budgetLine,
  ];
}

async function loadMerchants(
  client: AssistantHttpClient,
  mallAgentId: string,
  type: "restaurant" | "cinema",
  atIso: string,
): Promise<Merchant[]> {
  const res = await client.searchMerchants(mallAgentId, { type, at: atIso });
  if (res.status !== 200) return [];
  const merchants = (res.body as { merchants?: Merchant[] }).merchants ?? [];
  return merchants.filter((m) => m.is_open !== false);
}

export async function buildDatePlans(input: {
  client: AssistantHttpClient;
  requirements: DateRequirements;
  now?: Date;
  maxOptions?: number;
}): Promise<PlanFlowResult> {
  const now = input.now ?? new Date();
  const req = input.requirements;
  const budgetCents = Math.round(req.budget_yuan * 100);
  const maxOptions = input.maxOptions ?? 3;
  const suggestions: string[] = [];

  const discovery = await input.client.discover();
  if (discovery.status !== 200) {
    return {
      requirements: req,
      options: [],
      failure_reason: "无法读取平台入口",
      suggestions: ["确认 API 已启动"],
    };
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
    return {
      requirements: req,
      options: [],
      failure_reason: "入口列表里没有商场 Agent",
      suggestions: [],
    };
  }

  const atIso = `${req.date}T18:00:00+08:00`;
  const restaurants = await loadMerchants(input.client, mallAgentId, "restaurant", atIso);
  const cinemas = await loadMerchants(input.client, mallAgentId, "cinema", atIso);
  if (restaurants.length === 0) {
    return {
      requirements: req,
      options: [],
      failure_reason: "商场里没有营业中的餐厅",
      suggestions: ["换一天或放宽时间"],
    };
  }
  if (cinemas.length === 0) {
    return {
      requirements: req,
      options: [],
      failure_reason: "商场里没有营业中的影院",
      suggestions: ["换一天"],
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
  if (showtimes.length === 0) {
    return {
      requirements: req,
      options: [],
      failure_reason: "没有符合开场时间/人数的场次",
      suggestions: [
        req.latest_show_start
          ? `${req.latest_show_start} 后可能还有场次，可放宽「最晚开场」`
          : "换一天或换片",
      ],
    };
  }

  const options: DatePlanOption[] = [];
  let noSeatCount = 0;
  let noSlotCount = 0;
  let timelineFailCount = 0;

  for (const restaurant of restaurants) {
    if (options.length >= maxOptions) break;
    const restaurantAgentId = parseAgentId(restaurant.card_url);
    if (!restaurantAgentId) continue;

    const avail = await input.client.callSkill(restaurantAgentId, "check_availability", {
      date: req.date,
      party_size: req.party_size,
    });
    const slots =
      avail.status === 200 ? ((avail.body as { slots?: string[] }).slots ?? []) : [];
    if (slots.length === 0) {
      noSlotCount += 1;
      continue;
    }

    const recommend = await input.client.callSkill(restaurantAgentId, "recommend_items", {
      party_size: req.party_size,
      budget_cents: budgetCents,
      constraints: {
        ...(req.no_spicy ? { no_spicy: true } : {}),
        ...(req.vegetarian ? { vegetarian: true } : {}),
      },
    });
    const menuItems =
      recommend.status === 200
        ? ((recommend.body as { items?: Array<{ name: string; quantity: number }> }).items ??
          [])
        : [];
    const menuCents =
      recommend.status === 200
        ? Number((recommend.body as { total_cents?: number }).total_cents ?? 0)
        : 0;
    const menuSummary =
      menuItems.length > 0
        ? menuItems.map((i) => `${i.name}×${i.quantity}`).join("、")
        : "按店内推荐";

    const walkRes = await input.client.walkingMinutes(mallAgentId, {
      from_merchant_id: restaurant.id,
      to_merchant_id: cinema.id,
    });
    const walkMinutes =
      walkRes.status === 200
        ? Number((walkRes.body as { minutes?: number }).minutes ?? 3)
        : 3;

    for (const show of showtimes) {
      if (options.length >= maxOptions) break;

      const seatMap = await input.client.callSkill(cinemaAgentId, "get_seat_map", {
        showtime_id: show.id,
      });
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

      // 选一个与电影衔接的订位档
      let dinnerStart: string | null = null;
      let timeline: DateTimeline | null = null;

      if (req.order === "eat_then_watch") {
        const candidates = [...slots].sort(
          (a, b) => Date.parse(b) - Date.parse(a),
        ); // 尽量晚吃，贴近开场
        for (const slot of candidates) {
          const tl = buildEatThenWatchTimeline({
            dinnerStartIso: slot,
            dinnerMinutes: req.dinner_minutes,
            walkMinutes,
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
        for (const slot of slots) {
          const tl = buildWatchThenEatTimeline({
            showStartIso: show.starts_at,
            showEndIso: show.ends_at,
            walkMinutes,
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
      const total = menuCents + ticketTotal;
      const within = total <= budgetCents;
      const option: DatePlanOption = {
        id: `${restaurant.id}:${show.id}:${dinnerStart}`,
        restaurant_agent_id: restaurantAgentId,
        restaurant_merchant_id: restaurant.id,
        restaurant_name: restaurant.name,
        restaurant_floor: restaurant.floor,
        dinner_start: dinnerStart,
        dinner_end: timeline.dinnerEndIso,
        menu_estimate_cents: menuCents,
        menu_summary: menuSummary,
        cinema_agent_id: cinemaAgentId,
        cinema_merchant_id: cinema.id,
        cinema_name: cinema.name,
        cinema_floor: cinema.floor,
        walk_minutes: walkMinutes,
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
        over_budget_cents: within ? 0 : total - budgetCents,
        timeline,
        summary_lines: [],
      };
      option.summary_lines = buildSummary(option);
      options.push(option);
    }
  }

  options.sort((a, b) => {
    if (a.within_budget !== b.within_budget) return a.within_budget ? -1 : 1;
    // 开场更贴近最晚偏好：有 latest 时离 latest 更近优先；否则较早开场优先
    return Date.parse(a.show_start) - Date.parse(b.show_start);
  });

  const trimmed = options.slice(0, maxOptions);
  if (trimmed.length === 0) {
    if (noSlotCount > 0) suggestions.push("换一家餐厅或换个时段");
    if (noSeatCount > 0) suggestions.push("换一场电影（连座不足）");
    if (timelineFailCount > 0) suggestions.push("放宽开场时间或改成先看后吃/先吃后看");
    if (suggestions.length === 0) suggestions.push("放宽预算或忌口后再试");
    return {
      requirements: req,
      options: [],
      failure_reason: "排不出时间对得上的方案",
      suggestions,
    };
  }

  // 超预算也返回，但必须标明
  return { requirements: req, options: trimmed, failure_reason: null, suggestions: [] };
}

/** 把方案格式化成对话回复（时间价格一律用代码字段） */
export function formatPlansForReply(result: PlanFlowResult): string {
  if (result.options.length === 0) {
    const tips =
      result.suggestions.length > 0
        ? `\n建议：${result.suggestions.join("；")}`
        : "";
    return `没能排出合适方案：${result.failure_reason ?? "未知原因"}。${tips}`;
  }
  const blocks = result.options.map((opt, index) => {
    const budgetTag = opt.within_budget ? "在预算内" : `超出 ${formatYuanFromCents(opt.over_budget_cents)} 元`;
    return [
      `方案 ${index + 1}（${budgetTag}）`,
      ...opt.summary_lines.map((line) => `· ${line}`),
    ].join("\n");
  });
  return `我按公开接口查了空位和场次，用代码排了时间并加总价格（不采用模型随口报的数字）。请选一套：\n\n${blocks.join("\n\n")}`;
}
