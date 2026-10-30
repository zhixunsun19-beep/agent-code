/**
 * 商家后台「商场」Tab：商场信息与入驻商家成员资格（C20d）。
 * 要 ADMIN_TOKEN；不进外部能力注册表。
 */

import {
  agents,
  cinemas,
  DEFAULT_MALL_WALKING_CONFIG,
  genericMerchants,
  malls,
  organizations,
  restaurants,
  type Db,
  type MallWalkingConfig,
} from "@agent-code/db";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { normalizeMiniappUrl } from "./external-url";
import { MINIAPP_DOMAIN_ALLOWLIST } from "./shop-onboard-rules";
import { isValidLogoDataUrl } from "./image-data-url";
import { DEFAULT_ACTIVE_MALL_ID, loadActiveMall, resolveActiveMallId } from "./active-mall";
import { registerMallImportRoutes } from "./admin-mall-import";
import { registerShopOnboardRoutes } from "./admin-shop-onboard";
import { normalizeWalkingConfig } from "./mall-walking";

/** C26a：头像品类 / 图标的固定可选值 */
export const AVATAR_CATEGORIES = ["餐厅", "影院", "商场", "其他"] as const;

/** @deprecated 用 DEFAULT_ACTIVE_MALL_ID / resolveActiveMallId */
export const DEFAULT_SEED_MALL_ID = DEFAULT_ACTIVE_MALL_ID;

export type MallView = {
  id: string;
  name: string;
  address: string;
  opening_hours: Record<string, string> | null;
  description: string;
  is_enabled: boolean;
  walking_config: MallWalkingConfig;
  agent_id: string | null;
};

export type MallMerchantView = {
  agent_id: string;
  business_type: "restaurant" | "cinema" | "generic";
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
  /** C27b：薄模板外链；餐厅/影院为 null */
  external_url: string | null;
  /** C27b：generic 店铺简介；餐厅/影院可空 */
  description: string;
  /** C38b：手机入口（运营可粘贴已核验 https） */
  mobile_entries?: Array<{
    platform?: string;
    label?: string;
    search_hint?: string;
    url?: string;
    verified?: boolean;
  }>;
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
  return loadActiveMall(db, mallId);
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
  genericName: genericMerchants.name,
  genericExternalUrl: genericMerchants.externalUrl,
  genericDescription: genericMerchants.description,
  genericMobileEntries: genericMerchants.mobileEntries,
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
  genericName: string | null;
  genericExternalUrl: string | null;
  genericDescription: string | null;
  genericMobileEntries?: unknown;
};

function toMerchantView(row: MerchantRow): MallMerchantView | null {
  if (
    row.businessType !== "restaurant" &&
    row.businessType !== "cinema" &&
    row.businessType !== "generic"
  ) {
    return null;
  }
  const shopName =
    row.businessType === "restaurant"
      ? row.restaurantName
      : row.businessType === "cinema"
        ? row.cinemaName
        : row.genericName;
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
    external_url: row.businessType === "generic" ? row.genericExternalUrl : null,
    description: row.businessType === "generic" ? (row.genericDescription ?? "") : "",
    mobile_entries: row.businessType === "generic" && Array.isArray(row.genericMobileEntries)
      ? row.genericMobileEntries
      : undefined,
  };
}

const MERCHANT_BASE_FILTER = and(
  eq(agents.kind, "venue"),
  inArray(agents.businessType, ["restaurant", "cinema", "generic"]),
);

async function listMallMerchants(db: Db): Promise<MallMerchantView[]> {
  const rows = await db
    .select(MERCHANT_COLUMNS)
    .from(agents)
    .leftJoin(restaurants, eq(restaurants.id, agents.restaurantId))
    .leftJoin(cinemas, eq(cinemas.id, agents.cinemaId))
    .leftJoin(genericMerchants, eq(genericMerchants.id, agents.genericMerchantId))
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
    .leftJoin(genericMerchants, eq(genericMerchants.id, agents.genericMerchantId))
    .where(and(MERCHANT_BASE_FILTER, eq(agents.id, agentId)))
    .limit(1);
  return row ? toMerchantView(row) : null;
}

export function registerAdminMallOnScope(scope: FastifyInstance, db: Db): void {
  scope.get("/mall", async (_request, reply) => {
    const mall = await loadMall(db, resolveActiveMallId());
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
      const mallId = resolveActiveMallId();
      const existing = await loadMall(db, mallId);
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

      await db.update(malls).set(patch).where(eq(malls.id, mallId));
      if (patch.name) {
        await db
          .update(agents)
          .set({ name: patch.name, updatedAt: new Date() })
          .where(
            and(
              eq(agents.mallId, mallId),
              eq(agents.kind, "venue"),
              eq(agents.businessType, "mall"),
            ),
          );
      }

      const updated = await loadMall(db, mallId);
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
            unit_number: { type: ["string", "null"], maxLength: 160 },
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

  /** C27b：新建通用薄模板店家（名片 + 外链，无菜单无收银） */
  scope.post<{
    Body: {
      name: string;
      description?: string;
      external_url?: string | null;
      address?: string;
      mall_id?: string | null;
      floor?: number | null;
      unit_number?: string | null;
      tags?: string[];
      discoverable_in_mall?: boolean;
      category?: string;
      avatar_icon?: string | null;
      opening_hours?: Record<string, string> | null;
      is_open?: boolean;
    };
  }>(
    "/mall/generic-merchants",
    {
      schema: {
        body: {
          type: "object",
          required: ["name"],
          additionalProperties: false,
          properties: {
            name: { type: "string", minLength: 1, maxLength: 100 },
            description: { type: "string", maxLength: 1000 },
            external_url: { type: ["string", "null"], maxLength: 2000 },
            address: { type: "string", maxLength: 200 },
            mall_id: { type: ["string", "null"], format: "uuid" },
            floor: { type: ["integer", "null"] },
            unit_number: { type: ["string", "null"], maxLength: 160 },
            tags: {
              type: "array",
              items: { type: "string", minLength: 1, maxLength: 40 },
              maxItems: 20,
            },
            discoverable_in_mall: { type: "boolean" },
            category: { type: "string", enum: [...AVATAR_CATEGORIES] },
            avatar_icon: { type: ["string", "null"], enum: [...AVATAR_CATEGORIES, null] },
            opening_hours: {
              type: ["object", "null"],
              additionalProperties: { type: "string" },
            },
            is_open: { type: "boolean" },
          },
        },
      },
    },
    async (request, reply) => {
      const name = request.body.name.trim();
      if (!name) {
        reply.code(400).send({ error: "invalid_name" });
        return;
      }
      const urlNorm = normalizeMiniappUrl(request.body.external_url, MINIAPP_DOMAIN_ALLOWLIST);
      if (!urlNorm.ok) {
        reply.code(400).send({ error: "invalid_external_url" });
        return;
      }
      const mallId =
        request.body.mall_id === undefined ? resolveActiveMallId() : request.body.mall_id;
      if (mallId !== null) {
        const [mallRow] = await db
          .select({ id: malls.id })
          .from(malls)
          .where(eq(malls.id, mallId))
          .limit(1);
        if (!mallRow) {
          reply.code(400).send({ error: "mall_not_found" });
          return;
        }
      }
      const [org] = await db.select({ id: organizations.id }).from(organizations).limit(1);
      if (!org) {
        reply.code(500).send({ error: "organization_missing" });
        return;
      }

      const [shop] = await db
        .insert(genericMerchants)
        .values({
          organizationId: org.id,
          name,
          address: (request.body.address ?? "").trim(),
          description: (request.body.description ?? "").trim(),
          externalUrl: urlNorm.url,
          openingHours: request.body.opening_hours ?? { "mon-sun": "10:00-22:00" },
          isOpen: request.body.is_open ?? true,
          // C33a：商场管理员直接建的店沿用老行为（建好即上架）；店主自助开通走 /mall/shop-onboard，默认未上架
          isPublished: true,
          publishedAt: new Date(),
          reviewStatus: "published",
        })
        .returning({ id: genericMerchants.id });

      if (!shop) {
        reply.code(500).send({ error: "create_failed" });
        return;
      }

      const [agent] = await db
        .insert(agents)
        .values({
          restaurantId: null,
          cinemaId: null,
          genericMerchantId: shop.id,
          mallId,
          tableId: null,
          name: `${name} Agent`,
          kind: "venue",
          businessType: "generic",
          status: "active",
          floor: request.body.floor ?? null,
          unitNumber: request.body.unit_number?.trim() || null,
          tags: (request.body.tags ?? []).map((x) => x.trim()).filter(Boolean),
          discoverableInMall: request.body.discoverable_in_mall ?? true,
          category: request.body.category ?? "其他",
          avatarIcon: request.body.avatar_icon ?? null,
        })
        .returning({ id: agents.id });

      if (!agent) {
        reply.code(500).send({ error: "create_failed" });
        return;
      }

      reply.code(201).send({ merchant: await loadMerchant(db, agent.id) });
    },
  );

  /** C27b：改 generic 店名片 / 外链 */
  scope.patch<{
    Params: { agentId: string };
    Body: {
      name?: string;
      description?: string;
      external_url?: string | null;
      address?: string;
      is_open?: boolean;
      opening_hours?: Record<string, string> | null;
    };
  }>(
    "/mall/generic-merchants/:agentId",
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
            name: { type: "string", minLength: 1, maxLength: 100 },
            description: { type: "string", maxLength: 1000 },
            external_url: { type: ["string", "null"], maxLength: 2000 },
            address: { type: "string", maxLength: 200 },
            is_open: { type: "boolean" },
            opening_hours: {
              type: ["object", "null"],
              additionalProperties: { type: "string" },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const existing = await loadMerchant(db, request.params.agentId);
      if (!existing || existing.business_type !== "generic") {
        reply.code(404).send({ error: "merchant_not_found" });
        return;
      }
      const [agentRow] = await db
        .select({ genericMerchantId: agents.genericMerchantId })
        .from(agents)
        .where(eq(agents.id, request.params.agentId))
        .limit(1);
      if (!agentRow?.genericMerchantId) {
        reply.code(404).send({ error: "merchant_not_found" });
        return;
      }

      const patch: {
        name?: string;
        description?: string;
        externalUrl?: string | null;
        address?: string;
        isOpen?: boolean;
        openingHours?: Record<string, string> | null;
        updatedAt?: Date;
      } = { updatedAt: new Date() };

      if (request.body.name !== undefined) {
        const trimmed = request.body.name.trim();
        if (!trimmed) {
          reply.code(400).send({ error: "invalid_name" });
          return;
        }
        patch.name = trimmed;
      }
      if (request.body.description !== undefined) {
        patch.description = request.body.description.trim();
      }
      if (request.body.address !== undefined) {
        patch.address = request.body.address.trim();
      }
      if (request.body.is_open !== undefined) {
        patch.isOpen = request.body.is_open;
      }
      if (request.body.opening_hours !== undefined) {
        patch.openingHours = request.body.opening_hours;
      }
      if (request.body.external_url !== undefined) {
        const urlNorm = normalizeMiniappUrl(request.body.external_url, MINIAPP_DOMAIN_ALLOWLIST);
        if (!urlNorm.ok) {
          reply.code(400).send({ error: "invalid_external_url" });
          return;
        }
        patch.externalUrl = urlNorm.url;
      }

      await db
        .update(genericMerchants)
        .set(patch)
        .where(eq(genericMerchants.id, agentRow.genericMerchantId));

      if (patch.name) {
        await db
          .update(agents)
          .set({ name: `${patch.name} Agent`, updatedAt: new Date() })
          .where(eq(agents.id, request.params.agentId));
      }

      reply.send({ merchant: await loadMerchant(db, request.params.agentId) });
    },
  );

  // C28d：批量导入薄店家 / 导出 CSV
  registerMallImportRoutes(scope, db);
  // C33b–C33d：店家自助开通
  registerShopOnboardRoutes(scope, db);
}
