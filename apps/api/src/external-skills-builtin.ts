/**
 * 内置对外能力实现。C17b：get_restaurant_info；其余在 C17c/d 追加。
 */

import { agents, restaurants, tables, type Db } from "@agent-code/db";
import { count, eq } from "drizzle-orm";

import {
  registerExternalSkillHandler,
  type ExternalSkillContext,
} from "./external-skills";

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
  const [row] = await dbRestaurant(context.db, context.restaurantId);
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

function dbRestaurant(db: Db, restaurantId: string) {
  return db
    .select({
      name: restaurants.name,
      address: restaurants.address,
      openingHours: restaurants.openingHours,
      isOpen: restaurants.isOpen,
    })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);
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

let registered = false;

/** 幂等注册内置 handler（buildApp 时调一次） */
export function ensureBuiltinExternalSkillsRegistered(): void {
  if (registered) {
    return;
  }
  registerExternalSkillHandler("get_restaurant_info", handleGetRestaurantInfo);
  registered = true;
}
