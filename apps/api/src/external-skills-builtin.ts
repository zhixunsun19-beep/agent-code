/**
 * 内置对外能力实现（C17b/c 只读能力）。
 */

import { agents, genericMerchants, restaurants, tables, type Db } from "@agent-code/db";
import { count, eq } from "drizzle-orm";

import {
  handleCinemaAsk,
  handleGetCinemaInfo,
  handleGetSeatMap,
  handleListFilms,
  handleListShowtimes,
} from "./cinema-skills";
import { requestExchange, requestRefund } from "./cinema-refund-exchange";
import { getTicketStatusForClient, holdSeats, submitVirtualPayment } from "./cinema-tickets";
import {
  registerExternalSkillHandler,
  type ExternalSkillContext,
} from "./external-skills";
import { handleGenericAsk, handleGetProfile, handleListLinks } from "./generic-skills";
import { asksWriteAction } from "./mall-ask-rules";
import {
  handleAskShopAgent,
  handleGetMallInfo,
  handleGetMerchant,
  handleMallAsk,
  handleSearchMerchants,
  handleWalkingMinutes,
} from "./mall-skills";
import { requestReservationCancel } from "./reservation-cancel";
import {
  createReservationRequest,
  getReservationStatusForClient,
  listAvailableSlots,
} from "./reservations";

async function countTables(db: Db, restaurantId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(tables)
    .where(eq(tables.restaurantId, restaurantId));
  return Number(row?.value ?? 0);
}

function requireRestaurantId(context: ExternalSkillContext): string | null {
  return context.restaurantId;
}

export async function handleGetRestaurantInfo(
  _args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const restaurantId = requireRestaurantId(context);
  if (!restaurantId) {
    return { status: 404, body: { error: "restaurant_not_found" } };
  }

  const [row] = await context.db
    .select({
      name: restaurants.name,
      address: restaurants.address,
      openingHours: restaurants.openingHours,
      isOpen: restaurants.isOpen,
    })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);

  if (!row) {
    return { status: 404, body: { error: "restaurant_not_found" } };
  }

  return {
    status: 200,
    body: {
      name: row.name,
      address: row.address,
      opening_hours: row.openingHours,
      is_open: row.isOpen,
      table_count: await countTables(context.db, restaurantId),
    },
  };
}

async function handleRestaurantAsk(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const restaurantId = requireRestaurantId(context);
  if (!restaurantId) {
    return { status: 404, body: { error: "restaurant_not_found" } };
  }

  const question = String(args.question ?? "");
  if (question.length > 200) {
    return { status: 400, body: { error: "invalid_arguments" } };
  }

  const [row] = await context.db
    .select({
      name: restaurants.name,
      address: restaurants.address,
      openingHours: restaurants.openingHours,
      isOpen: restaurants.isOpen,
      description: restaurants.description,
    })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);

  if (!row) {
    return { status: 404, body: { error: "restaurant_not_found" } };
  }

  if (asksWriteAction(question)) {
    return {
      status: 200,
      body: {
        answer: "这个我这边不办理点餐和下单，请到店家自己的小程序。",
        item_ids: [],
        rejected_tools: [],
      },
    };
  }

  const hours = row.openingHours ? JSON.stringify(row.openingHours) : "未填写";
  const result = await context.chatModel.chat({
    system: `你是${row.name}的只读导购。只能根据店名、地址、营业时间、简介回答，不能点餐、下单、订位。店名：${row.name}。地址：${row.address}。是否营业：${row.isOpen ? "是" : "否"}。营业时间：${hours}。简介：${row.description}`,
    history: [],
    message: question,
  });

  return {
    status: 200,
    body: {
      answer: result.content,
      item_ids: [],
      rejected_tools: [],
    },
  };
}

export async function handleAsk(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (context.businessType === "cinema") {
    return handleCinemaAsk(args, context);
  }
  if (context.businessType === "mall") {
    return handleMallAsk(args, context);
  }
  if (context.businessType === "generic") {
    return handleGenericAsk(args, context);
  }
  return handleRestaurantAsk(args, context);
}

export async function handleCheckAvailability(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const restaurantId = requireRestaurantId(context);
  if (!restaurantId) {
    return { status: 404, body: { error: "restaurant_not_found" } };
  }

  return listAvailableSlots(
    context.db,
    restaurantId,
    String(args.date),
    Number(args.party_size),
    context.now,
  );
}

export async function handleCreateReservationRequest(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const restaurantId = requireRestaurantId(context);
  if (!restaurantId) {
    return { status: 404, body: { error: "restaurant_not_found" } };
  }

  return createReservationRequest(context.db, {
    restaurantId,
    clientId: context.clientId,
    partySize: Number(args.party_size),
    reservedForIso: String(args.reserved_for),
    contactName: String(args.contact_name),
    contactPhone: String(args.contact_phone),
    note: typeof args.note === "string" ? args.note : undefined,
    webBaseUrl: context.webBaseUrl,
    now: context.now,
  });
}

export async function handleGetReservationStatus(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  return getReservationStatusForClient(context.db, {
    reservationId: String(args.reservation_id),
    clientId: context.clientId,
    now: context.now,
  });
}

export async function handleRequestReservationCancel(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!context.restaurantId) {
    return { status: 404, body: { error: "restaurant_not_found" } };
  }
  return requestReservationCancel(context.db, {
    reservationId: String(args.reservation_id),
    clientId: context.clientId,
    webBaseUrl: context.webBaseUrl,
    now: context.now,
  });
}

export async function handleHoldSeats(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const cinemaId = context.cinemaId;
  if (!cinemaId) {
    return { status: 404, body: { error: "cinema_not_found" } };
  }

  const seatsRaw = args.seats;
  const seats = Array.isArray(seatsRaw) ? seatsRaw.map((s) => String(s)) : [];

  const ticketTypes = Array.isArray(args.ticket_types)
    ? args.ticket_types.map((t) => String(t))
    : undefined;

  return holdSeats(context.db, {
    cinemaId,
    clientId: context.clientId,
    showtimeId: String(args.showtime_id),
    seats,
    ticketTypes,
    contactName: String(args.contact_name),
    contactPhone: String(args.contact_phone),
    webBaseUrl: context.webBaseUrl,
    now: context.now,
  });
}

export async function handleSubmitVirtualPayment(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  return submitVirtualPayment(context.db, {
    orderId: String(args.order_id),
    clientId: context.clientId,
    amountCents: Number(args.amount_cents),
    idempotencyKey: String(args.idempotency_key),
    now: context.now,
  });
}

export async function handleGetTicketStatus(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  return getTicketStatusForClient(context.db, {
    orderId: String(args.order_id),
    clientId: context.clientId,
    now: context.now,
  });
}

export async function handleRequestRefund(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!context.cinemaId) {
    return { status: 404, body: { error: "cinema_not_found" } };
  }
  return requestRefund(context.db, {
    orderId: String(args.order_id),
    clientId: context.clientId,
    webBaseUrl: context.webBaseUrl,
    now: context.now,
  });
}

export async function handleRequestExchange(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!context.cinemaId) {
    return { status: 404, body: { error: "cinema_not_found" } };
  }
  const seatsRaw = args.seats;
  const seats = Array.isArray(seatsRaw) ? seatsRaw.map((s) => String(s)) : [];
  const ticketTypes = Array.isArray(args.ticket_types)
    ? args.ticket_types.map((t) => String(t))
    : undefined;
  return requestExchange(context.db, {
    orderId: String(args.order_id),
    clientId: context.clientId,
    newShowtimeId: String(args.showtime_id),
    seats,
    ticketTypes,
    webBaseUrl: context.webBaseUrl,
    now: context.now,
  });
}

export type ActiveVenueAgent = {
  businessType: "restaurant" | "cinema" | "mall" | "generic";
  restaurantId: string | null;
  cinemaId: string | null;
  mallId: string | null;
  genericMerchantId: string | null;
};

/**
 * 加载启用中的门店 Agent（含商家类型）。
 * 桌位 / 停用 / 不存在 / 缺 business_type → null。
 */
export async function loadActiveVenueAgent(
  db: Db,
  agentId: string,
): Promise<ActiveVenueAgent | null> {
  const [row] = await db
    .select({
      restaurantId: agents.restaurantId,
      cinemaId: agents.cinemaId,
      mallId: agents.mallId,
      genericMerchantId: agents.genericMerchantId,
      kind: agents.kind,
      status: agents.status,
      businessType: agents.businessType,
      genericIsPublished: genericMerchants.isPublished,
    })
    .from(agents)
    .leftJoin(genericMerchants, eq(genericMerchants.id, agents.genericMerchantId))
    .where(eq(agents.id, agentId))
    .limit(1);

  if (!row || row.kind !== "venue" || row.status !== "active" || !row.businessType) {
    return null;
  }
  // C33d：未上架的薄店家按不存在处理（不泄露「有这家但没上架」）
  if (row.businessType === "generic" && row.genericIsPublished !== true) {
    return null;
  }

  return {
    businessType: row.businessType,
    restaurantId: row.restaurantId,
    cinemaId: row.cinemaId,
    mallId: row.mallId,
    genericMerchantId: row.genericMerchantId,
  };
}

/** @deprecated 用 loadActiveVenueAgent；仅餐厅场景兼容 */
export async function loadActiveVenueRestaurantId(
  db: Db,
  agentId: string,
): Promise<{ restaurantId: string } | null> {
  const venue = await loadActiveVenueAgent(db, agentId);
  if (!venue || !venue.restaurantId) {
    return null;
  }
  return { restaurantId: venue.restaurantId };
}

/** 注册内置 handler（同名覆盖，可重复调用） */
export function ensureBuiltinExternalSkillsRegistered(): void {
  registerExternalSkillHandler("get_restaurant_info", handleGetRestaurantInfo);
  registerExternalSkillHandler("ask", handleAsk);
  registerExternalSkillHandler("check_availability", handleCheckAvailability);
  registerExternalSkillHandler("create_reservation_request", handleCreateReservationRequest);
  registerExternalSkillHandler("get_reservation_status", handleGetReservationStatus);
  registerExternalSkillHandler("request_reservation_cancel", handleRequestReservationCancel);

  registerExternalSkillHandler("get_cinema_info", handleGetCinemaInfo);
  registerExternalSkillHandler("list_films", handleListFilms);
  registerExternalSkillHandler("list_showtimes", handleListShowtimes);
  registerExternalSkillHandler("get_seat_map", handleGetSeatMap);
  registerExternalSkillHandler("hold_seats", handleHoldSeats);
  registerExternalSkillHandler("get_ticket_status", handleGetTicketStatus);
  registerExternalSkillHandler("submit_virtual_payment", handleSubmitVirtualPayment);
  registerExternalSkillHandler("request_refund", handleRequestRefund);
  registerExternalSkillHandler("request_exchange", handleRequestExchange);

  registerExternalSkillHandler("search_merchants", handleSearchMerchants);
  registerExternalSkillHandler("get_merchant", handleGetMerchant);
  registerExternalSkillHandler("walking_minutes", handleWalkingMinutes);
  registerExternalSkillHandler("get_mall_info", handleGetMallInfo);
  registerExternalSkillHandler("ask_shop_agent", handleAskShopAgent);

  registerExternalSkillHandler("get_profile", handleGetProfile);
  registerExternalSkillHandler("list_links", handleListLinks);
}
