/**
 * 商家后台「商场」Tab：商场信息与入驻商家成员资格（C20d）。
 * 要 ADMIN_TOKEN；不进外部能力注册表。
 */

import {
  agents,
  cinemas,
  DEFAULT_MALL_WALKING_CONFIG,
  malls,
  restaurants,
  type Db,
  type MallWalkingConfig,
} from "@agent-code/db";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { isValidLogoDataUrl } from "./image-data-url";
import { normalizeWalkingConfig } from "./mall-walking";

/** C26a：头像品类 / 图标的固定可选值 */
export const AVATAR_CATEGORIES = ["餐厅", "影院", "商场", "其他"] as const;

/** 种子演示商场 */
export const DEFAULT_SEED_MALL_ID = "a2000000-0000-4000-8000-000000000001";

export type MallView = {
  id: string;
  name: string;
  address: string;
  opening_hours: Record<string, string> | null;
  description: string;
  is_enabled: boolean;
  walking_config: MallWalkingConfig;
};

export type MallMerchantView = {
  agent_id: string;
  business_type: "restaurant" | "cinema";
  shop_name: string;
  mall_id: string | null;
  floor: number | null;
  unit_number: string | null;
  tags: string[];
  discoverable_in_mall: boolean;
  /** C26a：头像品类 */
  category: string;
  /** C26a：图标名，空＝跟品类走 */
  avatar_icon: string | null;
  /** C26a：Logo（data URL），空＝用品类色 + 图标 */
  avatar_url: string | null;
};

function isOpeningHours(value: unknown): value is Record<string, string> {
  if (value === null) {
    return true;
  }

  if (typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  return Object.entries(value).every(
    ([key, entry]) => typeof key === "string" && key.length > 0 && typeof entry === "string",
  );
}

function isWalkingConfig(value: unknown): value is MallWalkingConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const same = (value as { same_floor_minutes?: unknown }).same_floor_minutes;
  const per = (value as { per_floor_minutes?: unknown }).per_floor_minutes;
  return typeof same === "number" && Number.isFinite(same) && same >= 0
    && typeof per === "number" && Number.isFinite(per) && per >= 0;
}

async function loadMall(db: Db, mallId: string): Promise<MallView | null> {
  const [row] = await db
    .select({
      id: malls.id,
      name: malls.name,
      address: malls.address,
      openingHours: malls.openingHours,
      description: malls.description,
      isEnabled: malls.isEnabled,
      walkingConfig: malls.walkingConfig,
    })
    .from(malls)
    .where(eq(malls.id, mallId))
    .limit(1);

  if (!row) {
    return null;
  }

  return {
    id: row.id,
    name: row.name,
    address: row.address,
    opening_hours: row.openingHours,
    description: row.description,
    is_enabled: row.isEnabled,
    walking_config: normalizeWalkingConfig(row.walkingConfig ?? DEFAULT_MALL_WALKING_CONFIG),
  };
}

const MERCHANT_COLUMNS = {
  agentId: agents.id,
  businessType: agents.businessType,
  mallId: agents.mallId,
  floor: agents.floor,
  unitNumber: agents.unitNumber,
  tags: agents.tags,
  discoverableInMall: agents.discoverableInMall,
  category: agents.category,
  avatarIcon: agents.avatarIcon,
  avatarUrl: agents.avatarUrl,
  restaurantName: restaurants.name,
  cinemaName: cinemas.name,
};

type MerchantRow = {
  agentId: string;
  businessType: string | null;
  mallId: string | null;
  floor: number | null;
  unitNumber: string | null;
  tags: string[] | null;
  discoverableInMall: boolean;
  category: string;
  avatarIcon: string | null;
  avatarUrl: string | null;
  restaurantName: string | null;
  cinemaName: string | null;
};

function toMerchantView(row: MerchantRow): MallMerchantView | null {
  if (row.businessType !== "restaurant" && row.businessType !== "cinema") {
    return null;
  }
  const shopName = row.businessType === "restaurant" ? row.restaurantName : row.cinemaName;
  if (!shopName) {
    return null;
  }
  return {
    agent_id: row.agentId,
    business_type: row.businessType,
    shop_name: shopName,
    mall_id: row.mallId,
    floor: row.floor,
    unit_number: row.unitNumber,
    tags: row.tags ?? [],
    discoverable_in_mall: row.discoverableInMall,
    category: row.category,
    avatar_icon: row.avatarIcon,
    avatar_url: row.avatarUrl,
  };
}

const MERCHANT_BASE_FILTER = and(
  eq(agents.kind, "venue"),
  inArray(agents.businessType, ["restaurant", "cinema"]),
);

async function listMallMerchants(db: Db): Promise<MallMerchantView[]> {
  const rows = await db
    .select(MERCHANT_COLUMNS)
    .from(agents)
    .leftJoin(restaurants, eq(restaurants.id, agents.restaurantId))
    .leftJoin(cinemas, eq(cinemas.id, agents.cinemaId))
    .where(MERCHANT_BASE_FILTER)
    .orderBy(asc(agents.createdAt));

  const result: MallMerchantView[] = [];
  for (const row of rows) {
    const view = toMerchantView(row);
    if (view) {
      result.push(view);
    }
  }
  return result;
}

/** 按 id 只查一行（不再读全部商家，更不会把别家的 Logo 大图一起读出来） */
async function loadMerchant(
  db: Db,
  agentId: string,
): Promise<MallMerchantView | null> {
  const [row] = await db
    .select(MERCHANT_COLUMNS)
    .from(agents)
    .leftJoin(restaurants, eq(restaurants.id, agents.restaurantId))
    .leftJoin(cinemas, eq(cinemas.id, agents.cinemaId))
    .where(and(MERCHANT_BASE_FILTER, eq(agents.id, agentId)))
    .limit(1);
  return row ? toMerchantView(row) : null;
}

export function registerAdminMallOnScope(scope: FastifyInstance, db: Db): void {
  scope.get("/mall", async (_request, reply) => {
    const mall = await loadMall(db, DEFAULT_SEED_MALL_ID);
    if (!mall) {
      reply.code(404).send({ error: "mall_not_found" });
      return;
    }
    reply.send({ mall });
  });

  scope.get("/malls", async (_request, reply) => {
    const rows = await db
      .select({
        id: malls.id,
        name: malls.name,
        address: malls.address,
        openingHours: malls.openingHours,
        description: malls.description,
        isEnabled: malls.isEnabled,
        walkingConfig: malls.walkingConfig,
      })
      .from(malls)
      .orderBy(asc(malls.createdAt));

    reply.send({
      malls: rows.map((row) => ({
        id: row.id,
        name: row.name,
        address: row.address,
        opening_hours: row.openingHours,
        description: row.description,
        is_enabled: row.isEnabled,
        walking_config: normalizeWalkingConfig(
          row.walkingConfig ?? DEFAULT_MALL_WALKING_CONFIG,
        ),
      })),
    });
  });

  scope.patch<{
    Body: {
      name?: string;
      address?: string;
      opening_hours?: Record<string, string> | null;
      description?: string;
      is_enabled?: boolean;
      walking_config?: MallWalkingConfig;
    };
  }>(
    "/mall",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            name: { type: "string", minLength: 1, maxLength: 100 },
            address: { type: "string", minLength: 1, maxLength: 200 },
            opening_hours: {
              type: ["object", "null"],
              additionalProperties: { type: "string" },
            },
            description: { type: "string", maxLength: 1000 },
            is_enabled: { type: "boolean" },
            walking_config: {
              type: "object",
              additionalProperties: false,
              required: ["same_floor_minutes", "per_floor_minutes"],
              properties: {
                same_floor_minutes: { type: "number", minimum: 0 },
                per_floor_minutes: { type: "number", minimum: 0 },
              },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const existing = await loadMall(db, DEFAULT_SEED_MALL_ID);
      if (!existing) {
        reply.code(404).send({ error: "mall_not_found" });
        return;
      }

      const { name, address, opening_hours, description, is_enabled, walking_config } =
        request.body;

      if (opening_hours !== undefined && !isOpeningHours(opening_hours)) {
        reply.code(400).send({ error: "invalid_opening_hours" });
        return;
      }

      if (walking_config !== undefined && !isWalkingConfig(walking_config)) {
        reply.code(400).send({ error: "invalid_walking_config" });
        return;
      }

      const patch: {
        name?: string;
        address?: string;
        openingHours?: Record<string, string> | null;
        description?: string;
        isEnabled?: boolean;
        walkingConfig?: MallWalkingConfig;
        updatedAt?: Date;
      } = { updatedAt: new Date() };

      if (name !== undefined) {
        const trimmed = name.trim();
        if (!trimmed) {
          reply.code(400).send({ error: "invalid_name" });
          return;
        }
        patch.name = trimmed;
      }

      if (address !== undefined) {
        const trimmed = address.trim();
        if (!trimmed) {
          reply.code(400).send({ error: "invalid_address" });
          return;
        }
        patch.address = trimmed;
      }

      if (opening_hours !== undefined) {
        patch.openingHours = opening_hours;
      }

      if (description !== undefined) {
        patch.description = description.trim();
      }

      if (is_enabled !== undefined) {
        patch.isEnabled = is_enabled;
      }

      if (walking_config !== undefined) {
        patch.walkingConfig = normalizeWalkingConfig(walking_config);
      }

      await db.update(malls).set(patch).where(eq(malls.id, DEFAULT_SEED_MALL_ID));

      const updated = await loadMall(db, DEFAULT_SEED_MALL_ID);
      reply.send({ mall: updated });
    },
  );

  scope.get("/mall/merchants", async (_request, reply) => {
    reply.send({ merchants: await listMallMerchants(db) });
  });

  scope.patch<{
    Params: { agentId: string };
    Body: {
      mall_id?: string | null;
      floor?: number | null;
      unit_number?: string | null;
      tags?: string[];
      discoverable_in_mall?: boolean;
      category?: string;
      avatar_icon?: string | null;
    };
  }>(
    "/mall/merchants/:agentId",
    {
      schema: {
        params: {
          type: "object",
          required: ["agentId"],
          additionalProperties: false,
          properties: { agentId: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            mall_id: { type: ["string", "null"], format: "uuid" },
            floor: { type: ["integer", "null"] },
            unit_number: { type: ["string", "null"], maxLength: 40 },
            tags: {
              type: "array",
              items: { type: "string", minLength: 1, maxLength: 40 },
              maxItems: 20,
            },
            discoverable_in_mall: { type: "boolean" },
            category: { type: "string", enum: [...AVATAR_CATEGORIES] },
            avatar_icon: { type: ["string", "null"], enum: [...AVATAR_CATEGORIES, null] },
          },
        },
      },
    },
    async (request, reply) => {
      const existing = await loadMerchant(db, request.params.agentId);
      if (!existing) {
        reply.code(404).send({ error: "merchant_not_found" });
        return;
      }

      const { mall_id, floor, unit_number, tags, discoverable_in_mall, category, avatar_icon } =
        request.body;

      if (mall_id !== undefined && mall_id !== null) {
        const [mallRow] = await db
          .select({ id: malls.id })
          .from(malls)
          .where(eq(malls.id, mall_id))
          .limit(1);
        if (!mallRow) {
          reply.code(400).send({ error: "mall_not_found" });
          return;
        }
      }

      const patch: {
        mallId?: string | null;
        floor?: number | null;
        unitNumber?: string | null;
        tags?: string[];
        discoverableInMall?: boolean;
        category?: string;
        avatarIcon?: string | null;
        updatedAt?: Date;
      } = { updatedAt: new Date() };

      if (category !== undefined) {
        patch.category = category;
      }
      if (avatar_icon !== undefined) {
        patch.avatarIcon = avatar_icon;
      }
      if (mall_id !== undefined) {
        patch.mallId = mall_id;
      }
      if (floor !== undefined) {
        patch.floor = floor;
      }
      if (unit_number !== undefined) {
        patch.unitNumber = unit_number === null ? null : unit_number.trim() || null;
      }
      if (tags !== undefined) {
        patch.tags = tags.map((t) => t.trim()).filter(Boolean);
      }
      if (discoverable_in_mall !== undefined) {
        patch.discoverableInMall = discoverable_in_mall;
      }

      await db.update(agents).set(patch).where(eq(agents.id, request.params.agentId));

      const updated = await loadMerchant(db, request.params.agentId);
      reply.send({ merchant: updated });
    },
  );

  /**
   * C26a：上传 Logo。专用接口；只改 URL 里这一家（后台是单一 ADMIN_TOKEN，没有按商家区分的账号）。
   * 不存在 / 不是商场里的店铺（含桌位 Agent、商场 Agent）→ 404。
   */
  scope.put<{ Params: { agentId: string }; Body: { avatar_url?: unknown } }>(
    "/mall/merchants/:agentId/avatar",
    {
      schema: {
        params: {
          type: "object",
          required: ["agentId"],
          additionalProperties: false,
          properties: { agentId: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object",
          required: ["avatar_url"],
          additionalProperties: false,
          properties: { avatar_url: {} },
        },
      },
    },
    async (request, reply) => {
      const existing = await loadMerchant(db, request.params.agentId);
      if (!existing) {
        reply.code(404).send({ error: "merchant_not_found" });
        return;
      }
      const value = request.body.avatar_url;
      if (!isValidLogoDataUrl(value)) {
        reply.code(400).send({ error: "invalid_image" });
        return;
      }
      await db
        .update(agents)
        .set({ avatarUrl: value, updatedAt: new Date() })
        .where(eq(agents.id, request.params.agentId));
      reply.send({ merchant: await loadMerchant(db, request.params.agentId) });
    },
  );

  scope.delete<{ Params: { agentId: string } }>(
    "/mall/merchants/:agentId/avatar",
    {
      schema: {
        params: {
          type: "object",
          required: ["agentId"],
          additionalProperties: false,
          properties: { agentId: { type: "string", format: "uuid" } },
        },
      },
    },
    async (request, reply) => {
      const existing = await loadMerchant(db, request.params.agentId);
      if (!existing) {
        reply.code(404).send({ error: "merchant_not_found" });
        return;
      }
      await db
        .update(agents)
        .set({ avatarUrl: null, updatedAt: new Date() })
        .where(eq(agents.id, request.params.agentId));
      reply.send({ merchant: await loadMerchant(db, request.params.agentId) });
    },
  );
}
