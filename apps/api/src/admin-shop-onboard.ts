/**
 * C33b：店家自助开通 —— 保存 / 校验 / 链接白名单（要 ADMIN_TOKEN）。
 * C33d：保存即自动建 agents 行；上架 / 下架。
 *
 * 店主填的文字「存原文」，对外输出一律在 generic-skills / mall 侧清洗（见 C33e）。
 */

import { agents, genericMerchants, malls, organizations, type Db, type MobileEntry } from "@agent-code/db";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { normalizeMiniappUrl } from "./external-url";
import { validateMobileEntries } from "./mobile-entries";
import { dropInjectionText } from "./shop-faq";
import {
  DESCRIPTION_MAX_CHARS,
  FAQ_LIMITS,
  LOCATION_MAX_CHARS,
  MINIAPP_DOMAIN_ALLOWLIST,
  NAME_MAX_CHARS,
  SHOP_CATEGORIES,
  TOO_LONG_MESSAGE,
  onboardRulesPayload,
  type ShopCategory,
} from "./shop-onboard-rules";

import { DEFAULT_ACTIVE_MALL_ID, resolveActiveMallId } from "./active-mall";
import { shopOwnsAgent } from "./mall-auth";
import { generateShopToken, hashShopToken, rotateShopToken } from "./shop-token";

export const DEFAULT_ONBOARD_MALL_ID = DEFAULT_ACTIVE_MALL_ID;

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const HOURS_RE = /^([01]\d|2[0-3]):[0-5]\d\s*-\s*([01]\d|2[0-4]):[0-5]\d$/;

export type FaqItem = { q: string; a: string };

/** Mercur Vendor DTO 不含 status：店主开通/改资料不能改审核或上架状态。 */
export const SHOP_STATUS_FIELDS = [
  "status",
  "review_status",
  "is_published",
  "isPublished",
  "status_reason",
  "rejection_reason",
  "published",
  "listing_status",
] as const;

const SHOP_STATUS_FIELD_SET = new Set<string>(SHOP_STATUS_FIELDS);
const SHOP_STATUS_FIELD_ERROR = "不能改审核或上架状态";

export type OnboardInput = {
  name: string;
  category: ShopCategory;
  floor: number;
  unit_number: string | null;
  opening_hours: string;
  description: string;
  faq: FaqItem[];
  miniapp_url: string | null;
  mobile_entries: MobileEntry[];
};

export type FieldErrors = Record<string, string>;

function chars(s: string): number {
  return [...s].length;
}

/**
 * 校验店主交上来的表；partial=true 时只校验出现的字段（改资料用）。
 * 返回中文字段错误；任何一项超长都提示「请写短一点」。
 */
export function validateOnboardInput(
  raw: unknown,
  partial = false,
  options: { allowVerified?: boolean } = {},
): { ok: true; data: Partial<OnboardInput> } | { ok: false; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const data: Partial<OnboardInput> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: { form: "表单格式不对" } };
  }
  const body = raw as Record<string, unknown>;
  const allowed = new Set([
    "name",
    "category",
    "floor",
    "unit_number",
    "opening_hours",
    "description",
    "faq",
    "miniapp_url",
    "mobile_entries",
    "mall_id",
  ]);
  for (const key of Object.keys(body)) {
    if (SHOP_STATUS_FIELD_SET.has(key)) errors[key] = SHOP_STATUS_FIELD_ERROR;
    else if (!allowed.has(key)) errors[key] = "不认识的字段";
  }
  const has = (k: string) => body[k] !== undefined;

  if (!partial || has("name")) {
    const v = typeof body.name === "string" ? body.name.trim() : "";
    if (!v) errors.name = "店名必填";
    else if (chars(v) > NAME_MAX_CHARS) errors.name = `${TOO_LONG_MESSAGE}（店名最多 ${NAME_MAX_CHARS} 字）`;
    else if (CONTROL_CHARS.test(v)) errors.name = "店名里有不能用的字符";
    else data.name = v;
  }

  if (!partial || has("category")) {
    const v = body.category;
    if (typeof v !== "string" || !v) errors.category = "请选择品类";
    else if (!(SHOP_CATEGORIES as readonly string[]).includes(v))
      errors.category = `品类只能选：${SHOP_CATEGORIES.join("、")}`;
    else data.category = v as ShopCategory;
  }

  if (!partial || has("floor")) {
    const v = body.floor;
    const n = typeof v === "string" && /^-?\d+$/.test(v.trim()) ? Number(v.trim()) : v;
    if (v === undefined || v === null || v === "") errors.floor = "楼层必填";
    else if (typeof n !== "number" || !Number.isInteger(n) || n < -10 || n > 200)
      errors.floor = "楼层要填整数（比如 2，地下一层填 -1）";
    else data.floor = n;
  }

  if (has("unit_number") || !partial) {
    const v = body.unit_number;
    if (v === undefined || v === null || v === "") data.unit_number = null;
    else if (typeof v !== "string") errors.unit_number = "位置格式不对";
    else if (chars(v.trim()) > LOCATION_MAX_CHARS)
      errors.unit_number = `${TOO_LONG_MESSAGE}（位置最多 ${LOCATION_MAX_CHARS} 字）`;
    else if (CONTROL_CHARS.test(v)) errors.unit_number = "位置里有不能用的字符";
    else data.unit_number = v.trim() || null;
  }

  if (!partial || has("opening_hours")) {
    const v = typeof body.opening_hours === "string" ? body.opening_hours.trim() : "";
    if (!v) errors.opening_hours = "营业时间必填，格式如 10:00-22:00";
    else if (!HOURS_RE.test(v)) errors.opening_hours = "营业时间格式要像 10:00-22:00";
    else data.opening_hours = v.replace(/\s+/g, "");
  }

  if (!partial || has("description")) {
    const v = body.description;
    if (v === undefined || v === null) data.description = "";
    else if (typeof v !== "string") errors.description = "介绍格式不对";
    else if (chars(v.trim()) > DESCRIPTION_MAX_CHARS)
      errors.description = `${TOO_LONG_MESSAGE}（介绍最多 ${DESCRIPTION_MAX_CHARS} 字）`;
    else if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/.test(v))
      errors.description = "介绍里有不能用的字符";
    else {
      const cleaned = dropInjectionText(v.trim());
      if (v.trim() && !cleaned) errors.description = "介绍去掉不能保存的句子后是空的";
      else data.description = cleaned;
    }
  }

  if (!partial || has("faq")) {
    const v = body.faq ?? [];
    if (!Array.isArray(v)) errors.faq = "常见问答格式不对";
    else if (v.length > FAQ_LIMITS.maxItems)
      errors.faq = `${TOO_LONG_MESSAGE}（常见问答最多 ${FAQ_LIMITS.maxItems} 条）`;
    else {
      const items: FaqItem[] = [];
      v.forEach((item, i) => {
        const row = item as Record<string, unknown> | null;
        const q = typeof row?.q === "string" ? row.q.trim() : "";
        const a = typeof row?.a === "string" ? row.a.trim() : "";
        if (!row || typeof row !== "object") {
          errors[`faq.${i}`] = "这条问答格式不对";
          return;
        }
        if (!q && !a) return; // 空行忽略
        if (!q) errors[`faq.${i}.q`] = "问题没填";
        else if (chars(q) > FAQ_LIMITS.maxQuestionChars)
          errors[`faq.${i}.q`] = `${TOO_LONG_MESSAGE}（问题最多 ${FAQ_LIMITS.maxQuestionChars} 字）`;
        else if (CONTROL_CHARS.test(q)) errors[`faq.${i}.q`] = "问题里有不能用的字符";
        if (!a) errors[`faq.${i}.a`] = "回答没填";
        else if (chars(a) > FAQ_LIMITS.maxAnswerChars)
          errors[`faq.${i}.a`] = `${TOO_LONG_MESSAGE}（回答最多 ${FAQ_LIMITS.maxAnswerChars} 字）`;
        else if (CONTROL_CHARS.test(a)) errors[`faq.${i}.a`] = "回答里有不能用的字符";
        const cleanQ = dropInjectionText(q);
        const cleanA = dropInjectionText(a);
        if (cleanQ && cleanA) items.push({ q: cleanQ, a: cleanA });
      });
      data.faq = items;
    }
  }

  if (!partial || has("miniapp_url")) {
    const norm = normalizeMiniappUrl(body.miniapp_url, MINIAPP_DOMAIN_ALLOWLIST);
    if (!norm.ok)
      errors.miniapp_url =
        "链接不在允许范围：只能填白名单 https（微信/美团/淘宝/抖音或已核验品牌官网）。无核实 URL 不编链接";
    else data.miniapp_url = norm.url;
  }

  if (has("mobile_entries") || !partial) {
    const parsed = validateMobileEntries(has("mobile_entries") ? body.mobile_entries : [], {
      allowVerified: options.allowVerified === true,
    });
    if (!parsed.ok) errors.mobile_entries = parsed.error;
    else data.mobile_entries = parsed.entries;
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  if (partial && Object.keys(data).length === 0) return { ok: false, errors: { form: "没有要改的内容" } };
  return { ok: true, data };
}

export type OnboardShopView = {
  agent_id: string;
  name: string;
  category: string;
  floor: number | null;
  unit_number: string | null;
  opening_hours: string | null;
  description: string;
  faq: FaqItem[];
  miniapp_url: string | null;
  mobile_entries: MobileEntry[];
  is_published: boolean;
  published_at: string | null;
  review_status: "draft" | "pending" | "published" | "rejected";
  rejection_reason: string | null;
  status_label: string;
};

function statusLabel(
  review: "draft" | "pending" | "published" | "rejected",
  published: boolean,
  reason: string | null,
): string {
  if (review === "published" || published) return "已上架";
  if (review === "pending") return "待审核";
  if (review === "rejected") return reason ? `已驳回：${reason}` : "已驳回";
  return "已保存，未上架";
}

export async function loadOnboardShop(db: Db, agentId: string): Promise<OnboardShopView | null> {
  const [row] = await db
    .select({
      agentId: agents.id,
      name: genericMerchants.name,
      category: genericMerchants.category,
      floor: agents.floor,
      unitNumber: agents.unitNumber,
      openingHours: genericMerchants.openingHours,
      description: genericMerchants.description,
      faq: genericMerchants.faq,
      externalUrl: genericMerchants.externalUrl,
      mobileEntries: genericMerchants.mobileEntries,
      isPublished: genericMerchants.isPublished,
      publishedAt: genericMerchants.publishedAt,
      reviewStatus: genericMerchants.reviewStatus,
      rejectionReason: genericMerchants.rejectionReason,
    })
    .from(agents)
    .innerJoin(genericMerchants, eq(genericMerchants.id, agents.genericMerchantId))
    .where(and(eq(agents.id, agentId), eq(agents.kind, "venue"), eq(agents.businessType, "generic")))
    .limit(1);
  if (!row) return null;
  return {
    agent_id: row.agentId,
    name: row.name,
    category: row.category,
    floor: row.floor,
    unit_number: row.unitNumber,
    opening_hours: row.openingHours?.["mon-sun"] ?? null,
    description: row.description,
    faq: row.faq ?? [],
    miniapp_url: row.externalUrl,
    mobile_entries: row.mobileEntries ?? [],
    is_published: row.isPublished,
    published_at: row.publishedAt ? row.publishedAt.toISOString() : null,
    review_status: (row.reviewStatus as OnboardShopView["review_status"]) ?? "draft",
    rejection_reason: row.rejectionReason,
    status_label: statusLabel(
      (row.reviewStatus as OnboardShopView["review_status"]) ?? "draft",
      row.isPublished,
      row.rejectionReason,
    ),
  };
}

const AGENT_ID_PARAMS = {
  type: "object",
  required: ["agentId"],
  additionalProperties: false,
  properties: { agentId: { type: "string", format: "uuid" } },
} as const;

async function genericIdFor(db: Db, agentId: string): Promise<string | null> {
  const [row] = await db
    .select({ gid: agents.genericMerchantId })
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.kind, "venue"), eq(agents.businessType, "generic")))
    .limit(1);
  return row?.gid ?? null;
}

export function registerShopOnboardRoutes(scope: FastifyInstance, db: Db): void {
  scope.get("/mall/shop-onboard/rules", async () => onboardRulesPayload());

  scope.get("/mall/shop/me", async (request, reply) => {
    const auth = request.mallAuth;
    if (auth?.role !== "shop") {
      reply.code(403).send({ error: "ops_use_shop_onboard" });
      return;
    }
    const shop = await loadOnboardShop(db, auth.agentId);
    if (!shop) {
      reply.code(404).send({ error: "merchant_not_found" });
      return;
    }
    reply.send({ shop });
  });

  scope.post<{ Body: unknown }>("/mall/shop-onboard", async (request, reply) => {
    if (request.mallAuth?.role === "shop") {
      reply.code(403).send({ error: "shop_cannot_create" });
      return;
    }
    const result = validateOnboardInput(request.body, false, { allowVerified: true });
    if (!result.ok) {
      reply.code(400).send({ error: "validation_failed", fields: result.errors });
      return;
    }
    const input = result.data as OnboardInput;
    const rawMall = (request.body as Record<string, unknown>).mall_id;
    const mallId = typeof rawMall === "string" && rawMall ? rawMall : resolveActiveMallId();
    if (!/^[0-9a-f-]{36}$/i.test(mallId)) {
      reply.code(400).send({ error: "validation_failed", fields: { mall_id: "商场不存在" } });
      return;
    }
    const [mallRow] = await db.select({ id: malls.id }).from(malls).where(eq(malls.id, mallId)).limit(1);
    if (!mallRow) {
      reply.code(400).send({ error: "validation_failed", fields: { mall_id: "商场不存在" } });
      return;
    }
    const [org] = await db.select({ id: organizations.id }).from(organizations).limit(1);
    if (!org) {
      reply.code(500).send({ error: "organization_missing" });
      return;
    }
    const plainToken = generateShopToken();
    const agentId = await db.transaction(async (tx) => {
      const [shop] = await tx
        .insert(genericMerchants)
        .values({
          organizationId: org.id,
          name: input.name,
          address: "",
          description: input.description,
          externalUrl: input.miniapp_url,
          openingHours: { "mon-sun": input.opening_hours },
          isOpen: true,
          faq: input.faq,
          mobileEntries: input.mobile_entries,
          category: input.category,
          isPublished: false,
          publishedAt: null,
          reviewStatus: "draft",
          rejectionReason: null,
          shopTokenHash: hashShopToken(plainToken),
        })
        .returning({ id: genericMerchants.id });
      const [agent] = await tx
        .insert(agents)
        .values({
          restaurantId: null,
          cinemaId: null,
          genericMerchantId: shop!.id,
          mallId,
          tableId: null,
          name: `${input.name} Agent`,
          kind: "venue",
          businessType: "generic",
          status: "active",
          floor: input.floor,
          unitNumber: input.unit_number,
          tags: [input.category],
          discoverableInMall: true,
          category: "其他",
          avatarIcon: null,
        })
        .returning({ id: agents.id });
      return agent!.id;
    });
    reply.code(201).send({
      agent_id: agentId,
      shop: await loadOnboardShop(db, agentId),
      shop_token: plainToken,
    });
  });

  scope.get<{ Params: { agentId: string } }>(
    "/mall/shop-onboard/:agentId",
    { schema: { params: AGENT_ID_PARAMS } },
    async (request, reply) => {
      if (request.mallAuth?.role === "shop" && !shopOwnsAgent(request.mallAuth, request.params.agentId)) {
        reply.code(403).send({ error: "shop_forbidden" });
        return;
      }
      const shop = await loadOnboardShop(db, request.params.agentId);
      if (!shop) {
        reply.code(404).send({ error: "merchant_not_found" });
        return;
      }
      reply.send({ shop });
    },
  );

  /** 改资料：店主保存后若已上架则回到待审；运营改资料不自动下架 */
  scope.patch<{ Params: { agentId: string }; Body: unknown }>(
    "/mall/shop-onboard/:agentId",
    { schema: { params: AGENT_ID_PARAMS } },
    async (request, reply) => {
      if (request.mallAuth?.role === "shop" && !shopOwnsAgent(request.mallAuth, request.params.agentId)) {
        reply.code(403).send({ error: "shop_forbidden" });
        return;
      }
      const gid = await genericIdFor(db, request.params.agentId);
      if (!gid) {
        reply.code(404).send({ error: "merchant_not_found" });
        return;
      }
      const result = validateOnboardInput(request.body, true, {
        allowVerified: request.mallAuth?.role === "ops",
      });
      if (!result.ok) {
        reply.code(400).send({ error: "validation_failed", fields: result.errors });
        return;
      }
      if ((request.body as Record<string, unknown>).mall_id !== undefined) {
        reply.code(400).send({ error: "validation_failed", fields: { mall_id: "不能改所属商场" } });
        return;
      }
      const d = result.data;
      const now = new Date();
      const [current] = await db
        .select({
          isPublished: genericMerchants.isPublished,
          reviewStatus: genericMerchants.reviewStatus,
          name: genericMerchants.name,
          mobileEntries: genericMerchants.mobileEntries,
        })
        .from(genericMerchants)
        .where(eq(genericMerchants.id, gid))
        .limit(1);
      const currentName = current?.name ?? "";
      await db.transaction(async (tx) => {
        const shopPatch: Partial<typeof genericMerchants.$inferInsert> = { updatedAt: now };
        if (request.mallAuth?.role === "shop" && current?.isPublished) {
          shopPatch.isPublished = false;
          shopPatch.reviewStatus = "pending";
          shopPatch.publishedAt = null;
        }
        if (d.name !== undefined) shopPatch.name = d.name;
        if (d.category !== undefined) shopPatch.category = d.category;
        if (d.description !== undefined) shopPatch.description = d.description;
        if (d.faq !== undefined) shopPatch.faq = d.faq;
        if (d.miniapp_url !== undefined) shopPatch.externalUrl = d.miniapp_url;
        if (d.mobile_entries !== undefined) {
          if (request.mallAuth?.role === "shop") {
            const prevVerified = new Set(
              (current?.mobileEntries ?? [])
                .filter((entry) => entry.verified === true && entry.url)
                .map((entry) => entry.url as string),
            );
            shopPatch.mobileEntries = d.mobile_entries.map((entry) => ({
              ...entry,
              verified: Boolean(entry.url && prevVerified.has(entry.url)),
            }));
          } else {
            shopPatch.mobileEntries = d.mobile_entries;
          }
        }
        else if (request.mallAuth?.role === "shop" && d.miniapp_url !== undefined) {
          shopPatch.mobileEntries = d.miniapp_url
            ? [
                {
                  platform: "wechat_mp",
                  label: "店铺外链",
                  search_hint: (d.name ?? currentName) || "店铺",
                  url: d.miniapp_url,
                  verified: false,
                },
              ]
            : [];
        }
        if (d.opening_hours !== undefined) shopPatch.openingHours = { "mon-sun": d.opening_hours };
        await tx.update(genericMerchants).set(shopPatch).where(eq(genericMerchants.id, gid));
        const agentPatch: Partial<typeof agents.$inferInsert> = { updatedAt: now };
        if (d.name !== undefined) agentPatch.name = `${d.name} Agent`;
        if (d.floor !== undefined) agentPatch.floor = d.floor;
        if (d.unit_number !== undefined) agentPatch.unitNumber = d.unit_number;
        if (d.category !== undefined) agentPatch.tags = [d.category];
        await tx.update(agents).set(agentPatch).where(eq(agents.id, request.params.agentId));
      });
      reply.send({ shop: await loadOnboardShop(db, request.params.agentId) });
    },
  );

  /** C33d：上架 / 下架 —— 对商场马上生效 */
  for (const action of ["publish", "unpublish"] as const) {
    scope.post<{ Params: { agentId: string } }>(
      `/mall/generic-merchants/:agentId/${action}`,
      { schema: { params: AGENT_ID_PARAMS } },
      async (request, reply) => {
        if (request.mallAuth?.role === "shop") {
          reply.code(403).send({ error: "shop_cannot_publish" });
          return;
        }
        const gid = await genericIdFor(db, request.params.agentId);
        if (!gid) {
          reply.code(404).send({ error: "merchant_not_found" });
          return;
        }
        const now = new Date();
        if (action === "publish") {
          const [current] = await db
            .select({ reviewStatus: genericMerchants.reviewStatus })
            .from(genericMerchants)
            .where(eq(genericMerchants.id, gid))
            .limit(1);
          if (current?.reviewStatus !== "pending") {
            reply.code(409).send({ error: "not_pending" });
            return;
          }
          await db
            .update(genericMerchants)
            .set({
              isPublished: true,
              publishedAt: now,
              updatedAt: now,
              reviewStatus: "published",
              rejectionReason: null,
            })
            .where(eq(genericMerchants.id, gid));
        } else {
          await db
            .update(genericMerchants)
            .set({ isPublished: false, updatedAt: now, reviewStatus: "draft" })
            .where(eq(genericMerchants.id, gid));
        }
        reply.send({ shop: await loadOnboardShop(db, request.params.agentId) });
      },
    );
  }

  scope.post<{ Params: { agentId: string } }>(
    "/mall/shop-onboard/:agentId/submit",
    { schema: { params: AGENT_ID_PARAMS } },
    async (request, reply) => {
      if (request.mallAuth?.role === "shop" && !shopOwnsAgent(request.mallAuth, request.params.agentId)) {
        reply.code(403).send({ error: "shop_forbidden" });
        return;
      }
      const gid = await genericIdFor(db, request.params.agentId);
      if (!gid) {
        reply.code(404).send({ error: "merchant_not_found" });
        return;
      }
      const now = new Date();
      await db
        .update(genericMerchants)
        .set({
          reviewStatus: "pending",
          isPublished: false,
          publishedAt: null,
          rejectionReason: null,
          updatedAt: now,
        })
        .where(eq(genericMerchants.id, gid));
      reply.send({ shop: await loadOnboardShop(db, request.params.agentId) });
    },
  );

  scope.get("/mall/reviews/pending", async (request, reply) => {
    if (request.mallAuth?.role !== "ops") {
      reply.code(403).send({ error: "ops_only" });
      return;
    }
    const mallId = resolveActiveMallId();
    const rows = await db
      .select({ agentId: agents.id })
      .from(agents)
      .innerJoin(genericMerchants, eq(genericMerchants.id, agents.genericMerchantId))
      .where(
        and(
          eq(agents.mallId, mallId),
          eq(agents.kind, "venue"),
          eq(agents.businessType, "generic"),
          eq(genericMerchants.reviewStatus, "pending"),
        ),
      );
    const shops = [];
    for (const row of rows) {
      const shop = await loadOnboardShop(db, row.agentId);
      if (shop) shops.push(shop);
    }
    reply.send({ shops });
  });

  scope.post<{ Params: { agentId: string }; Body: { reason?: string } }>(
    "/mall/generic-merchants/:agentId/approve",
    { schema: { params: AGENT_ID_PARAMS } },
    async (request, reply) => {
      if (request.mallAuth?.role !== "ops") {
        reply.code(403).send({ error: "ops_only" });
        return;
      }
      const gid = await genericIdFor(db, request.params.agentId);
      if (!gid) {
        reply.code(404).send({ error: "merchant_not_found" });
        return;
      }
      const [current] = await db
        .select({ reviewStatus: genericMerchants.reviewStatus })
        .from(genericMerchants)
        .where(eq(genericMerchants.id, gid))
        .limit(1);
      if (current?.reviewStatus !== "pending") {
        reply.code(409).send({ error: "not_pending" });
        return;
      }
      const now = new Date();
      await db
        .update(genericMerchants)
        .set({
          reviewStatus: "published",
          isPublished: true,
          publishedAt: now,
          rejectionReason: null,
          updatedAt: now,
        })
        .where(eq(genericMerchants.id, gid));
      reply.send({ shop: await loadOnboardShop(db, request.params.agentId) });
    },
  );

  scope.post<{ Params: { agentId: string }; Body: { reason?: string } }>(
    "/mall/generic-merchants/:agentId/reject",
    {
      schema: {
        params: AGENT_ID_PARAMS,
        body: {
          type: "object",
          additionalProperties: false,
          properties: { reason: { type: "string", maxLength: 200 } },
        },
      },
    },
    async (request, reply) => {
      if (request.mallAuth?.role !== "ops") {
        reply.code(403).send({ error: "ops_only" });
        return;
      }
      const gid = await genericIdFor(db, request.params.agentId);
      if (!gid) {
        reply.code(404).send({ error: "merchant_not_found" });
        return;
      }
      const reason = typeof request.body?.reason === "string" ? request.body.reason.trim() : "";
      if (!reason) {
        reply.code(400).send({ error: "rejection_reason_required" });
        return;
      }
      const now = new Date();
      await db
        .update(genericMerchants)
        .set({
          reviewStatus: "rejected",
          isPublished: false,
          publishedAt: null,
          rejectionReason: reason,
          updatedAt: now,
        })
        .where(eq(genericMerchants.id, gid));
      reply.send({ shop: await loadOnboardShop(db, request.params.agentId) });
    },
  );

  /** 重置店主口令：仅运营。明文只出现这一次。 */
  scope.post<{ Params: { agentId: string } }>(
    "/mall/generic-merchants/:agentId/shop-token",
    { schema: { params: AGENT_ID_PARAMS } },
    async (request, reply) => {
      if (request.mallAuth?.role !== "ops") {
        reply.code(403).send({ error: "ops_only" });
        return;
      }
      const gid = await genericIdFor(db, request.params.agentId);
      if (!gid) {
        reply.code(404).send({ error: "merchant_not_found" });
        return;
      }
      const shop_token = await rotateShopToken(db, gid);
      reply.send({ agent_id: request.params.agentId, shop_token });
    },
  );
}
