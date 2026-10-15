/**
 * C25a/C25b：顾客逛影院 + 看座位图（personal 3002）。
 *
 * C25a 部分只读，不接受任何价格字段，不产生订单。
 * 计价、座位数、停售判定全部复用现有模块，不复制逻辑：
 * - 计价：cinema-pricing.ts（parsePricingConfig / pricesByTicketType）
 * - 座位：cinema-seats.ts（buildSeatMap 的 available_count）
 * - 场次时长：cinema-schedule.ts（computeShowEndsAt）
 * - 停售：cinema-seat-rules.ts（isStopSale）
 *
 * 与 cinema-skills.ts 的 handleListShowtimes 的区别：那里把「已开场 / 已停售 /
 * is_on_sale=false」的场次**直接过滤掉**（给聊天模型用，只列能买的）；
 * 顾客页面要**照实返回并标记 sale_state**，让页面置灰、点不动。
 *
 * C25b 部分：座位图给顾客看。**锁座本身不写在这里**，仍然走 cinema-tickets.ts 的
 * holdSeats（同一个函数、同一套座位规则和计价），这里只负责读。
 */

import { cinemas, films, halls, showtimes, ticketOrders, type Db } from "@agent-code/db";
import { and, eq, gte, lt } from "drizzle-orm";

import { beijingDayUtcRange, parseYmd } from "./beijing-time";
import { parsePricingConfig, pricesByTicketType } from "./cinema-pricing";
import { computeShowEndsAt, DEFAULT_TRAILER_MINUTES } from "./cinema-schedule";
import { isStopSale } from "./cinema-seat-rules";
import { buildSeatMap, countAvailableSeats } from "./cinema-seats";
import { expirePendingTicketOrders, holdSeats } from "./cinema-tickets";
import { requestRefund } from "./cinema-refund-exchange";
import { TICKET_PENDING_TTL_MS } from "./human-confirm";

/**
 * 场次售卖状态：
 * - on_sale  可选可锁座
 * - started  已开场
 * - stopped  已过停售时间，或场次本身 is_on_sale=false（后台停售）
 */
export type ShowtimeSaleState = "on_sale" | "started" | "stopped";

export type ShowtimeSaleStateResult = {
  sale_state: ShowtimeSaleState;
  /** 中文原因，页面直接显示；on_sale 时为 null */
  sale_reason: string | null;
};

export type ShowtimePricingResult = {
  from_price_cents: number;
  prices_by_ticket_type: Record<string, number>;
};

/**
 * 售卖状态由服务器判定（C25a / C25d 共用）。
 *
 * `now` 可注入，测试不依赖真实时钟。
 */
export function resolveShowtimeSaleState(
  input: {
    startsAt: Date;
    isOnSale: boolean;
    stopSaleMinutesBefore: number | null;
    now: Date;
  },
): ShowtimeSaleStateResult {
  const minutes = input.stopSaleMinutesBefore ?? 15;

  if (!input.isOnSale) {
    return { sale_state: "stopped", sale_reason: "这场已停售" };
  }
  if (input.startsAt.getTime() <= input.now.getTime()) {
    return { sale_state: "started", sale_reason: "本场已开场" };
  }
  if (isStopSale(input.startsAt, input.now, minutes)) {
    return { sale_state: "stopped", sale_reason: `开场前 ${minutes} 分钟已停售` };
  }
  return { sale_state: "on_sale", sale_reason: null };
}

/** 影院名片：名字、地址、头图 */
export async function getCinemaCard(
  db: Db,
  cinemaId: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const [row] = await db
    .select({
      id: cinemas.id,
      name: cinemas.name,
      address: cinemas.address,
      description: cinemas.description,
      coverImage: cinemas.coverImage,
      isOpen: cinemas.isOpen,
    })
    .from(cinemas)
    .where(eq(cinemas.id, cinemaId))
    .limit(1);

  if (!row) {
    return { status: 404, body: { error: "cinema_not_found" } };
  }

  return {
    status: 200,
    body: {
      id: row.id,
      name: row.name,
      address: row.address,
      description: row.description,
      cover_image: row.coverImage,
      is_open: row.isOpen,
    },
  };
}

/**
 * 某影院的「上映影片 + 当天场次」。
 *
 * 已开场 / 已停售 / is_on_sale=false 的场次**照实返回**，只把 sale_state 标成
 * started / stopped，由页面置灰。起价 = 该场次三种票种里的最低价（服务器算）。
 */
export async function listCinemaFilmsWithShowtimes(
  db: Db,
  input: { cinemaId: string; date: string; now?: Date },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const date = input.date;
  if (!parseYmd(date)) {
    return { status: 400, body: { error: "invalid_date" } };
  }

  const now = input.now ?? new Date();

  const [cinema] = await db
    .select({
      id: cinemas.id,
      pricingConfig: cinemas.pricingConfig,
      stopSaleMinutesBefore: cinemas.stopSaleMinutesBefore,
      trailerMinutes: cinemas.trailerMinutes,
    })
    .from(cinemas)
    .where(eq(cinemas.id, input.cinemaId))
    .limit(1);

  if (!cinema) {
    return { status: 404, body: { error: "cinema_not_found" } };
  }

  const { start, end } = beijingDayUtcRange(date);

  // 当天该影院的所有场次（含已开场/已停售），按影片+开场时间排
  const rows = await db
    .select({
      showtimeId: showtimes.id,
      filmId: films.id,
      filmTitle: films.title,
      durationMinutes: films.durationMinutes,
      ratingNote: films.ratingNote,
      genreTags: films.genreTags,
      posterImage: films.posterImage,
      hallId: halls.id,
      hallName: halls.name,
      startsAt: showtimes.startsAt,
      priceCents: showtimes.priceCents,
      isOnSale: showtimes.isOnSale,
      language: showtimes.language,
      format: showtimes.format,
    })
    .from(showtimes)
    .innerJoin(films, eq(films.id, showtimes.filmId))
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .where(
      and(
        eq(halls.cinemaId, input.cinemaId),
        eq(films.isShowing, true),
        gte(showtimes.startsAt, start),
        lt(showtimes.startsAt, end),
      ),
    )
    .orderBy(showtimes.startsAt);

  const pricing = parsePricingConfig(cinema.pricingConfig);
  const filmMap = new Map<
    string,
    {
      id: string;
      title: string;
      duration_minutes: number;
      rating_note: string;
      genre_tags: string[];
      poster_image: string | null;
      showtimes: Array<Record<string, unknown>>;
    }
  >();

  for (const row of rows) {
    const sale = resolveShowtimeSaleState({
      startsAt: row.startsAt,
      isOnSale: row.isOnSale,
      stopSaleMinutesBefore: cinema.stopSaleMinutesBefore,
      now,
    });

    const prices = pricesByTicketType(row.priceCents, row.startsAt, pricing);
    const fromPriceCents = Math.min(...Object.values(prices));

    // 剩余座位只在还能买的时候算（置灰的场次前端不给选，算了也是白算）
    const seatsLeft =
      sale.sale_state === "on_sale"
        ? ((await countAvailableSeats(db, row.showtimeId, now)) ?? 0)
        : null;

    let entry = filmMap.get(row.filmId);
    if (!entry) {
      entry = {
        id: row.filmId,
        title: row.filmTitle,
        duration_minutes: row.durationMinutes,
        rating_note: row.ratingNote,
        genre_tags: row.genreTags ?? [],
        poster_image: row.posterImage,
        showtimes: [],
      };
      filmMap.set(row.filmId, entry);
    }

    entry.showtimes.push({
      id: row.showtimeId,
      hall_id: row.hallId,
      hall_name: row.hallName,
      starts_at: row.startsAt.toISOString(),
      ends_at: computeShowEndsAt(
        row.startsAt,
        row.durationMinutes,
        cinema.trailerMinutes ?? DEFAULT_TRAILER_MINUTES,
      ).toISOString(),
      language: row.language,
      format: row.format,
      /** 服务器算的最低价（分）；页面只负责显示成元 */
      from_price_cents: fromPriceCents,
      prices_by_ticket_type: prices,
      /** 总座 − 不可售 − 已售 − 锁着；不可买时为 null */
      seats_left: seatsLeft,
      sale_state: sale.sale_state,
      sale_reason: sale.sale_reason,
    });
  }

  return {
    status: 200,
    body: {
      date,
      timezone: "UTC+8",
      cinema_id: input.cinemaId,
      films: [...filmMap.values()],
    },
  };
}

/**
 * C25b：某场次的座位图（顾客视角）。
 *
 * 座位状态与图例全部由服务器给出：
 * - status：available / sold / held / blocked（复用 buildSeatMap，不复制规则）
 * - kind：standard / couple / accessible / blocked（情侣座、无障碍座）
 * - sale_state：这场还能不能锁（复用 C25a 的判定）
 * - locked_by_me：当前顾客自己锁着的座位（页面高亮，和「别人锁着」区分开）
 * - expires_in_seconds：锁座有效期（10 分钟），页面据此显示倒计时
 */
export async function getShowtimeSeatMapForCustomer(
  db: Db,
  input: { showtimeId: string; clientId: string; now?: Date },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const now = input.now ?? new Date();

  const [show] = await db
    .select({
      id: showtimes.id,
      cinemaId: halls.cinemaId,
      filmTitle: films.title,
      durationMinutes: films.durationMinutes,
      hallId: halls.id,
      hallName: halls.name,
      startsAt: showtimes.startsAt,
      priceCents: showtimes.priceCents,
      isOnSale: showtimes.isOnSale,
      pricingConfig: cinemas.pricingConfig,
      stopSaleMinutesBefore: cinemas.stopSaleMinutesBefore,
      trailerMinutes: cinemas.trailerMinutes,
    })
    .from(showtimes)
    .innerJoin(films, eq(films.id, showtimes.filmId))
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .innerJoin(cinemas, eq(cinemas.id, halls.cinemaId))
    .where(eq(showtimes.id, input.showtimeId))
    .limit(1);

  if (!show) {
    return { status: 404, body: { error: "showtime_not_found" } };
  }

  const sale = resolveShowtimeSaleState({
    startsAt: show.startsAt,
    isOnSale: show.isOnSale,
    stopSaleMinutesBefore: show.stopSaleMinutesBefore,
    now,
  });

  // 座位图复用 cinema-seats.buildSeatMap：情侣座/不可售/孤座规则都不复制
  const map = await buildSeatMap(db, input.showtimeId, now);
  if (map.status !== 200) {
    return { status: map.status, body: map.body };
  }

  // 当前顾客自己锁着的座位：从该顾客未过期的 pending_confirm 订单里取
  const myHeld = await loadMyHeldSeats(db, input.showtimeId, input.clientId, now);

  const seats = (map.body.seats as Array<Record<string, unknown>>).map((cell) => {
    const label = String(cell.label);
    const isMine = myHeld.has(label);
    return {
      row: cell.row,
      col: cell.col,
      label,
      status: cell.status,
      kind: cell.kind,
      locked_by_me: isMine,
    };
  });

  const pricing = parsePricingConfig(show.pricingConfig);
  const prices = pricesByTicketType(show.priceCents, show.startsAt, pricing);

  return {
    status: 200,
    body: {
      showtime_id: show.id,
      cinema_id: show.cinemaId,
      film_title: show.filmTitle,
      hall_name: show.hallName,
      hall_id: show.hallId,
      starts_at: show.startsAt.toISOString(),
      ends_at: computeShowEndsAt(
        show.startsAt,
        show.durationMinutes,
        show.trailerMinutes ?? DEFAULT_TRAILER_MINUTES,
      ).toISOString(),
      row_count: map.body.row_count,
      seats_per_row: map.body.seats_per_row,
      available_count: map.body.available_count,
      prices_by_ticket_type: prices,
      from_price_cents: Math.min(...Object.values(prices)),
      /** 页面据此显示倒计时；到点后座位会自动回到可选 */
      expires_in_seconds: Math.floor(TICKET_PENDING_TTL_MS / 1000),
      sale_state: sale.sale_state,
      sale_reason: sale.sale_reason,
      seats,
    },
  };
}

/**
 * C25b：当前顾客在这场锁着但还没付款的座位。
 *
 * 只认 `source_client_id = 本人` 且仍未过期（pending_confirm）的订单 ——
 * 这样页面才能把「我锁着的」和「别人锁着的」显示成两种颜色。
 */
async function loadMyHeldSeats(
  db: Db,
  showtimeId: string,
  clientId: string,
  now: Date,
): Promise<Set<string>> {
  const cutoff = new Date(now.getTime() - TICKET_PENDING_TTL_MS);
  const rows = await db
    .select({ seats: ticketOrders.seats, createdAt: ticketOrders.createdAt })
    .from(ticketOrders)
    .where(
      and(
        eq(ticketOrders.showtimeId, showtimeId),
        eq(ticketOrders.sourceClientId, clientId),
        eq(ticketOrders.status, "pending_confirm"),
      ),
    );
  const mine = new Set<string>();
  for (const row of rows) {
    // 顺手做懒过期判断：超过 10 分钟的不算「我锁着」
    if (row.createdAt.getTime() < cutoff.getTime()) continue;
    for (const seat of row.seats ?? []) {
      mine.add(seat.toUpperCase());
    }
  }
  return mine;
}

/**
 * C25b：顾客锁座（personal 层调用的入口）。
 *
 * 为什么包一层：personal 路由**不允许**直接 import cinema-tickets
 * （仓库既有的分层约束，由 personal-c22a / c22e 两条测试用静态检查锁住），
 * 顾客侧的一切影院读写都要从本模块过。
 *
 * 锁座本身仍然是 cinema-tickets.holdSeats —— **同一个函数、同一套座位规则和计价**，
 * 个人 Agent 方案页买票走的也是它，只是自动多了 ticket_seats 一座一票兜底。
 *
 * 安全：
 * - 总价只由服务器算（holdSeats 内部的 buildLineItems），本函数不接受任何价格入参。
 * - 情侣座成对 / 不留孤座 / 已开场 / 已停售 由服务器拒，返回中文 message。
 * - 并发撞座 → 数据库唯一索引 23505 → 409 seat_taken（不是 500）。
 */
export async function holdSeatsForCustomer(
  db: Db,
  input: {
    showtimeId: string;
    clientId: string;
    seats: string[];
    ticketTypes?: string[];
    contactName: string;
    contactPhone: string;
    webBaseUrl: string;
    now?: Date;
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const now = input.now ?? new Date();

  // 先取场次的 cinema_id：holdSeats 要 cinemaId 做归属校验。
  // 顺便验证场次存在；不存在直接 404，不查库做无谓的事。
  const [show] = await db
    .select({ cinemaId: halls.cinemaId })
    .from(showtimes)
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .where(eq(showtimes.id, input.showtimeId))
    .limit(1);

  if (!show) {
    return { status: 404, body: { error: "showtime_not_found" } };
  }

  return holdSeats(db, {
    cinemaId: show.cinemaId,
    clientId: input.clientId,
    showtimeId: input.showtimeId,
    seats: input.seats,
    ticketTypes: input.ticketTypes,
    contactName: input.contactName,
    contactPhone: input.contactPhone,
    webBaseUrl: input.webBaseUrl,
    now,
  });
}

// ── C25c 我的电影票 ────────────────────────────────────────────────────

/**
 * C25c：当前顾客的票列表。
 *
 * 归属过滤靠 `source_client_id = 当前顾客`（票据归属本来就是这个字段，
 * 个人 Agent 买票和顾客页面买票都写它）。别人的票**永远不会**出现在这里。
 *
 * `refund_deadline_at` / `refundable` / `refund_preview_cents` 全部由服务器算：
 * - 截止时间 = 开场时间 − cinemas.refund_minutes_before（与 C19f 的校验同一公式）
 * - 退票金额 = 已付金额（C19f 是**全额退，没有手续费规则**）
 * 页面只负责显示，不自己算。
 */
export async function listMyTicketOrders(
  db: Db,
  input: { clientId: string; now?: Date },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const now = input.now ?? new Date();
  // 先做懒过期：过期的 pending_confirm 应显示为「已过期」而不是一直挂着
  await expirePendingTicketOrders(db, undefined, now);

  const rows = await db
    .select({
      order: ticketOrders,
      startsAt: showtimes.startsAt,
      hallName: halls.name,
      filmTitle: films.title,
      cinemaName: cinemas.name,
      refundMinutesBefore: cinemas.refundMinutesBefore,
    })
    .from(ticketOrders)
    .innerJoin(showtimes, eq(showtimes.id, ticketOrders.showtimeId))
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .innerJoin(films, eq(films.id, showtimes.filmId))
    .innerJoin(cinemas, eq(cinemas.id, ticketOrders.cinemaId))
    // 关键：只看自己的票
    .where(eq(ticketOrders.sourceClientId, input.clientId))
    .orderBy(showtimes.startsAt);

  const list = rows.map((row) => decorateTicketOrder(row, now));

  return {
    status: 200,
    body: {
      timezone: "UTC+8",
      now: now.toISOString(),
      tickets: list,
    },
  };
}

/**
 * C25c：单张票详情。**别人的票一律 404**（不暴露这张票是否存在）。
 */
export async function getMyTicketOrder(
  db: Db,
  input: { orderId: string; clientId: string; now?: Date },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const now = input.now ?? new Date();
  await expirePendingTicketOrders(db, { orderId: input.orderId }, now);

  const [row] = await db
    .select({
      order: ticketOrders,
      startsAt: showtimes.startsAt,
      hallName: halls.name,
      filmTitle: films.title,
      cinemaName: cinemas.name,
      refundMinutesBefore: cinemas.refundMinutesBefore,
    })
    .from(ticketOrders)
    .innerJoin(showtimes, eq(showtimes.id, ticketOrders.showtimeId))
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .innerJoin(films, eq(films.id, showtimes.filmId))
    .innerJoin(cinemas, eq(cinemas.id, ticketOrders.cinemaId))
    .where(eq(ticketOrders.id, input.orderId))
    .limit(1);

  // 归属不符 → 404（和「不存在」同一个错误，不泄露别人有没有票）
  if (!row || row.order.sourceClientId !== input.clientId) {
    return { status: 404, body: { error: "ticket_order_not_found" } };
  }

  return { status: 200, body: decorateTicketOrder(row, now) };
}

/**
 * 把订单整形成页面直接能用的形状。
 *
 * 退票相关字段按 C19f 的同一套规则算：已出票、未检票、且没过截止时间才能退。
 * 全额退（无手续费），所以 refund_preview_cents 就等于已付金额。
 */
function decorateTicketOrder(
  row: {
    order: typeof ticketOrders.$inferSelect;
    startsAt: Date;
    hallName: string;
    filmTitle: string;
    cinemaName: string;
    refundMinutesBefore: number | null;
  },
  now: Date,
): Record<string, unknown> {
  const order = row.order;
  const minutes = row.refundMinutesBefore ?? 30;
  const deadline = new Date(row.startsAt.getTime() - minutes * 60 * 1000);
  const paid = order.paymentStatus === "paid_virtual";

  // 与 C19f loadIssuedOwnedOrder 的判断保持一致
  const refundable =
    order.status === "issued" && !order.checkedInAt && now.getTime() <= deadline.getTime();

  return {
    order_id: order.id,
    status: order.status,
    film_title: row.filmTitle,
    cinema_name: row.cinemaName,
    hall_name: row.hallName,
    starts_at: row.startsAt.toISOString(),
    seats: order.seats,
    seat_count: order.seatCount,
    total_cents: order.totalCents,
    line_items: order.lineItems ?? [],
    /** 取票码：已出票才有 */
    pickup_code: order.status === "issued" ? order.pickupCode : null,
    checked_in_at: order.checkedInAt?.toISOString() ?? null,
    confirmed_at: order.confirmedAt?.toISOString() ?? null,
    cancelled_at: order.cancelledAt?.toISOString() ?? null,
    expired_at: order.expiredAt?.toISOString() ?? null,
    payment_status: order.paymentStatus,
    paid_cents: paid ? order.totalCents : 0,
    refund_cents: order.status === "refunded" && paid ? order.totalCents : 0,
    pending_action: order.pendingAction,
    /** 退票截止时间（服务器算，页面只显示） */
    refund_deadline_at: deadline.toISOString(),
    /** 现在能不能退 */
    refundable,
    /** 退多少（全额退，无手续费）；不能退时为 null */
    refund_preview_cents: refundable && paid ? order.totalCents : null,
    /** 改签也要同一套资格判断 */
    exchangeable: refundable,
  };
}

/**
 * C25c：顾客申请退票（转调 C19f 的 requestRefund）。
 *
 * 和 holdSeatsForCustomer 同样的理由：personal 层不直接 import cinema-refund-exchange
 * （仓库既有分层约束），顾客侧的一切影院读写都从本模块过。
 *
 * **不做一键退**：requestRefund 只写入 pending_action + 真人确认令牌，
 * 顾客还要去确认页点一下才真正退票（与 C19f 行为一致）。
 */
export async function requestRefundForCustomer(
  db: Db,
  input: {
    orderId: string;
    clientId: string;
    webBaseUrl: string;
    now?: Date;
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  return requestRefund(db, {
    orderId: input.orderId,
    clientId: input.clientId,
    webBaseUrl: input.webBaseUrl,
    now: input.now ?? new Date(),
  });
}
