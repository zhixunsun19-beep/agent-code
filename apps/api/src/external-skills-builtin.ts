/**
 * 内置对外能力实现（C17b/c 只读能力）。
 */

import { agents, restaurants, tables, type Db } from "@agent-code/db";
import { count, eq } from "drizzle-orm";

import { runExternalAsk } from "./external-ask";
import { runExternalRecommend, type ExternalRecommendInput } from "./external-recommend";
import {
  registerExternalSkillHandler,
  type ExternalSkillContext,
} from "./external-skills";
import { getRestaurantMenu } from "./menu";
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

export async function handleGetRestaurantInfo(
  _args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const [row] = await context.db
    .select({
      name: restaurants.name,
      address: restaurants.address,
      openingHours: restaurants.openingHours,
      isOpen: restaurants.isOpen,
    })
    .from(restaurants)
    .where(eq(restaurants.id, context.restaurantId))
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
      table_count: await countTables(context.db, context.restaurantId),
    },
  };
}

export async function handleGetMenu(
  _args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const menu = await getRestaurantMenu(context.db, context.restaurantId);
  if (!menu) {
    return { status: 404, body: { error: "restaurant_not_found" } };
  }

  return {
    status: 200,
    body: {
      currency: menu.currency,
      categories: menu.categories.map((category) => ({
        id: category.id,
        name: category.name,
        items: category.items.map((item) => ({
          id: item.id,
          name: item.name,
          price_cents: item.priceCents,
          spicy_level: item.spicyLevel,
          description: item.description,
          tags: item.tags,
        })),
      })),
    },
  };
}

export async function handleRecommendItems(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const input: ExternalRecommendInput = {
    party_size: typeof args.party_size === "number" ? args.party_size : undefined,
    budget_cents: typeof args.budget_cents === "number" ? args.budget_cents : undefined,
    constraints:
      args.constraints && typeof args.constraints === "object"
        ? (args.constraints as ExternalRecommendInput["constraints"])
        : undefined,
  };
  return runExternalRecommend(context.db, context.restaurantId, input);
}

export async function handleAsk(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const question = String(args.question ?? "");
  if (question.length > 200) {
    return { status: 400, body: { error: "invalid_arguments" } };
  }

  const result = await runExternalAsk({
    db: context.db,
    chatModel: context.chatModel,
    restaurantId: context.restaurantId,
    question,
  });

  return {
    status: 200,
    body: {
      answer: result.answer,
      item_ids: result.item_ids,
      rejected_tools: result.rejected_tools,
    },
  };
}

export async function handleCheckAvailability(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  return listAvailableSlots(
    context.db,
    context.restaurantId,
    String(args.date),
    Number(args.party_size),
    context.now,
  );
}

export async function handleCreateReservationRequest(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  return createReservationRequest(context.db, {
    restaurantId: context.restaurantId,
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

/** 加载门店 Agent 对应的餐厅 id；非启用 venue → null */
export async function loadActiveVenueRestaurantId(
  db: Db,
  agentId: string,
): Promise<{ restaurantId: string } | null> {
  const [row] = await db
    .select({
      restaurantId: agents.restaurantId,
      kind: agents.kind,
      status: agents.status,
    })
    .from(agents)
    .where(eq(agents.id, agentId))
    .limit(1);

  if (!row || row.kind !== "venue" || row.status !== "active") {
    return null;
  }

  return { restaurantId: row.restaurantId };
}

/** 注册内置 handler（同名覆盖，可重复调用） */
export function ensureBuiltinExternalSkillsRegistered(): void {
  registerExternalSkillHandler("get_restaurant_info", handleGetRestaurantInfo);
  registerExternalSkillHandler("get_menu", handleGetMenu);
  registerExternalSkillHandler("recommend_items", handleRecommendItems);
  registerExternalSkillHandler("ask", handleAsk);
  registerExternalSkillHandler("check_availability", handleCheckAvailability);
  registerExternalSkillHandler("create_reservation_request", handleCreateReservationRequest);
  registerExternalSkillHandler("get_reservation_status", handleGetReservationStatus);
}
