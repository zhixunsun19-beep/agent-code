/**
 * 内置对外能力实现（只读：店名/地址/营业时间/导览）。
 */

import { agents, cinemas, genericMerchants, restaurants, tables, type Db } from "@agent-code/db";
import { count, eq } from "drizzle-orm";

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
  const restaurantId = context.restaurantId;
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
  const restaurantId = context.restaurantId;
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

export async function handleGetCinemaInfo(
  _args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const cinemaId = context.cinemaId;
  if (!cinemaId) {
    return { status: 404, body: { error: "cinema_not_found" } };
  }

  const [row] = await context.db
    .select({
      name: cinemas.name,
      address: cinemas.address,
      openingHours: cinemas.openingHours,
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
      name: row.name,
      address: row.address,
      opening_hours: row.openingHours,
      is_open: row.isOpen,
      hall_count: 0,
      demo: true,
      note: "演示用影院，不收费、非真实影院系统",
    },
  };
}

async function handleCinemaAsk(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const cinemaId = context.cinemaId;
  if (!cinemaId) {
    return { status: 404, body: { error: "cinema_not_found" } };
  }

  const question = String(args.question ?? "");
  if (question.length > 200) {
    return { status: 400, body: { error: "invalid_arguments" } };
  }

  const [row] = await context.db
    .select({
      name: cinemas.name,
      address: cinemas.address,
      openingHours: cinemas.openingHours,
      isOpen: cinemas.isOpen,
      description: cinemas.description,
    })
    .from(cinemas)
    .where(eq(cinemas.id, cinemaId))
    .limit(1);

  if (!row) {
    return { status: 404, body: { error: "cinema_not_found" } };
  }

  if (asksWriteAction(question)) {
    return {
      status: 200,
      body: {
        answer: "这个我这边不卖票、不锁座，请到店家自己的小程序。",
        rejected_tools: [],
      },
    };
  }

  const hours = row.openingHours ? JSON.stringify(row.openingHours) : "未填写";
  const result = await context.chatModel.chat({
    system: `你是${row.name}的只读导购。只能根据店名、地址、营业时间、简介回答，不能卖票、锁座、退改。店名：${row.name}。地址：${row.address}。是否营业：${row.isOpen ? "是" : "否"}。营业时间：${hours}。简介：${row.description}`,
    history: [],
    message: question,
  });

  return {
    status: 200,
    body: {
      answer: result.content,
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
      genericReviewStatus: genericMerchants.reviewStatus,
    })
    .from(agents)
    .leftJoin(genericMerchants, eq(genericMerchants.id, agents.genericMerchantId))
    .where(eq(agents.id, agentId))
    .limit(1);

  if (!row || row.kind !== "venue" || row.status !== "active" || !row.businessType) {
    return null;
  }
  if (
    row.businessType === "generic" &&
    (row.genericIsPublished !== true || row.genericReviewStatus !== "published")
  ) {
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
  registerExternalSkillHandler("get_cinema_info", handleGetCinemaInfo);

  registerExternalSkillHandler("search_merchants", handleSearchMerchants);
  registerExternalSkillHandler("get_merchant", handleGetMerchant);
  registerExternalSkillHandler("walking_minutes", handleWalkingMinutes);
  registerExternalSkillHandler("get_mall_info", handleGetMallInfo);
  registerExternalSkillHandler("ask_shop_agent", handleAskShopAgent);

  registerExternalSkillHandler("get_profile", handleGetProfile);
  registerExternalSkillHandler("list_links", handleListLinks);
}
