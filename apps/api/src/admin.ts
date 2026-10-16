import { randomInt } from "node:crypto";

import { agentCodes, agents, restaurants, tables, type Db } from "@agent-code/db";
import { and, asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { extractBearerToken, isAdminTokenValid } from "./auth";
import { registerAdminCinemaOnScope } from "./admin-cinema";
import { registerAdminExternalOnScope } from "./admin-external";
import { registerAdminHistoryRoutes } from "./admin-history";
import { registerAdminKitchenRoutes } from "./kitchen";
import { registerAdminMallOnScope } from "./admin-mall";
import { DEFAULT_SEED_RESTAURANT_ID, registerAdminMenuRoutes } from "./admin-menu";
import { registerAdminReservationOnScope } from "./admin-reservations";
import { registerAdminRestaurantRoutes } from "./admin-restaurant";
import { registerAdminStatsRoutes } from "./admin-stats";
import { registerAdminTableRoutes } from "./admin-tables";
import {
  ADMIN_ORDER_STAGE_FILTERS,
  acceptOrder,
  advanceOrderProgress,
  cancelOrderByStaff,
  listAdminOrders,
  listKitchenOrders,
  type AdminOrderStageFilter,
} from "./order";
import { registerQrRoutes } from "./qr";
import { registerAdminStaffRoutes } from "./staff";

const CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const CODE_LENGTH = 6;
const MAX_CODE_ATTEMPTS = 5;

export type AdminOptions = {
  db: Db;
  adminToken: string;
  webBaseUrl: string;
};

type AgentStatus = "active" | "disabled";

type CreateAgentBody = {
  restaurantId: string;
  name: string;
  tableId?: string | null;
};

type UpdateAgentBody = {
  name?: string;
  tableId?: string | null;
  status?: AgentStatus;
};

type UpdateCodeBody = {
  status: AgentStatus;
};

// ------------------------------------------------------------------ JSON Schema

const statusSchema = { type: "string", enum: ["active", "disabled"] };

const idParamsSchema = {
  type: "object",
  required: ["id"],
  additionalProperties: false,
  properties: { id: { type: "string", format: "uuid" } },
};

const codeParamsSchema = {
  type: "object",
  required: ["codeId"],
  additionalProperties: false,
  properties: { codeId: { type: "string" } },
};

const createAgentSchema = {
  type: "object",
  required: ["restaurantId", "name"],
  additionalProperties: false,
  properties: {
    restaurantId: { type: "string", format: "uuid" },
    name: { type: "string", minLength: 1 },
    tableId: { type: ["string", "null"], format: "uuid" },
  },
};

const updateAgentSchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    name: { type: "string", minLength: 1 },
    tableId: { type: ["string", "null"], format: "uuid" },
    status: statusSchema,
  },
};

/** 发新码不需要 body；写了 additionalProperties: false 就代表"客户端不许指定任何字段" */
const emptyBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {},
};

const updateCodeSchema = {
  type: "object",
  required: ["status"],
  additionalProperties: false,
  properties: { status: statusSchema },
};

// ---------------------------------------------------------------------- 查询

/** 助手 + 它挂的桌号标签（没挂桌就是 null） */
const agentColumns = {
  id: agents.id,
  restaurantId: agents.restaurantId,
  tableId: agents.tableId,
  name: agents.name,
  status: agents.status,
  tableLabel: tables.label,
  createdAt: agents.createdAt,
  updatedAt: agents.updatedAt,
};

async function findAgent(db: Db, id: string) {
  const [row] = await db
    .select(agentColumns)
    .from(agents)
    .leftJoin(tables, eq(tables.id, agents.tableId))
    .where(eq(agents.id, id));

  return row;
}

async function listAgents(db: Db) {
  return db
    .select(agentColumns)
    .from(agents)
    .leftJoin(tables, eq(tables.id, agents.tableId))
    .orderBy(asc(agents.createdAt));
}

async function listCodes(db: Db, agentId: string) {
  return db
    .select()
    .from(agentCodes)
    .where(eq(agentCodes.agentId, agentId))
    .orderBy(asc(agentCodes.codeId));
}

async function restaurantExists(db: Db, restaurantId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: restaurants.id })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId));

  return row !== undefined;
}

async function tableBelongsToRestaurant(
  db: Db,
  tableId: string,
  restaurantId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: tables.id })
    .from(tables)
    .where(and(eq(tables.id, tableId), eq(tables.restaurantId, restaurantId)));

  return row !== undefined;
}

// ------------------------------------------------------------------ 生成 codeId

function generateCodeId(): string {
  let suffix = "";

  for (let i = 0; i < CODE_LENGTH; i += 1) {
    suffix += CODE_ALPHABET.charAt(randomInt(CODE_ALPHABET.length));
  }

  return `AC-${suffix}`;
}

/**
 * 是不是「撞了唯一约束」（Postgres 23505）。
 * drizzle-orm 0.45 会把数据库报错包一层，真正的错误码在 error.cause.code 里，所以里外两层都看。
 */
export function isUniqueViolation(error: unknown): boolean {
  const candidates = [error, (error as { cause?: unknown } | null | undefined)?.cause];

  return candidates.some(
    (item) =>
      typeof item === "object" && item !== null && (item as { code?: unknown }).code === "23505",
  );
}

/** 撞唯一约束就换一个重试；试满 MAX_CODE_ATTEMPTS 次仍失败返回 undefined，由调用方转 500 */
export async function insertCodeWithGeneratedId(
  db: Db,
  agentId: string,
  generate: () => string = generateCodeId,
) {
  for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
    try {
      const [row] = await db
        .insert(agentCodes)
        .values({ codeId: generate(), agentId, status: "active" })
        .returning();

      if (row) {
        return row;
      }
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }
    }
  }

  return undefined;
}

// ---------------------------------------------------------------------- 路由

export function registerAdminRoutes(app: FastifyInstance, options: AdminOptions): void {
  const { db, adminToken, webBaseUrl } = options;

  app.register(
    async (scope) => {
      // 统一鉴权：整个 /api/admin 只有一个钩子，不逐个接口写
      scope.addHook("onRequest", async (request, reply) => {
        const header = request.headers.authorization;
        const token = typeof header === "string" ? extractBearerToken(header) : undefined;

        if (!isAdminTokenValid(token, adminToken)) {
          reply.code(401).send({ error: "unauthorized" });
        }
      });

      scope.get("/agents", async (_request, reply) => {
        reply.send(await listAgents(db));
      });

      scope.get<{ Params: { id: string } }>(
        "/agents/:id",
        { schema: { params: idParamsSchema } },
        async (request, reply) => {
          const agent = await findAgent(db, request.params.id);

          if (!agent) {
            reply.code(404).send({ error: "agent_not_found" });
            return;
          }

          reply.send({ ...agent, codes: await listCodes(db, request.params.id) });
        },
      );

      scope.post<{ Body: CreateAgentBody }>(
        "/agents",
        { schema: { body: createAgentSchema } },
        async (request, reply) => {
          const { restaurantId, name, tableId } = request.body;

          if (!(await restaurantExists(db, restaurantId))) {
            reply.code(400).send({ error: "restaurant_not_found" });
            return;
          }

          if (
            tableId !== undefined &&
            tableId !== null &&
            !(await tableBelongsToRestaurant(db, tableId, restaurantId))
          ) {
            reply.code(400).send({ error: "table_not_in_restaurant" });
            return;
          }

          const resolvedTableId = tableId ?? null;
          const isVenue = resolvedTableId === null;
          const [created] = await db
            .insert(agents)
            .values({
              restaurantId,
              name,
              tableId: resolvedTableId,
              kind: isVenue ? "venue" : "table",
              // 后台建的无桌助手默认是餐厅门店 Agent（影院走种子 / 后续后台）
              businessType: isVenue ? "restaurant" : null,
              category: isVenue ? "餐厅" : "其他",
            })
            .returning();

          if (!created) {
            reply.code(500).send({ error: "internal_error" });
            return;
          }

          reply.code(201).send(await findAgent(db, created.id));
        },
      );

      scope.patch<{ Params: { id: string }; Body: UpdateAgentBody }>(
        "/agents/:id",
        { schema: { params: idParamsSchema, body: updateAgentSchema } },
        async (request, reply) => {
          const existing = await findAgent(db, request.params.id);

          if (!existing) {
            reply.code(404).send({ error: "agent_not_found" });
            return;
          }

          const { name, tableId, status } = request.body;

          // 按助手现有的 restaurantId 判断桌子归属（影院 Agent 无餐厅，不能绑桌）
          if (tableId !== undefined && tableId !== null) {
            if (!existing.restaurantId) {
              reply.code(400).send({ error: "table_not_in_restaurant" });
              return;
            }
            if (!(await tableBelongsToRestaurant(db, tableId, existing.restaurantId))) {
              reply.code(400).send({ error: "table_not_in_restaurant" });
              return;
            }
          }

          const patch: UpdateAgentBody = {};
          if (name !== undefined) patch.name = name;
          if (tableId !== undefined) patch.tableId = tableId;
          if (status !== undefined) patch.status = status;

          await db.update(agents).set(patch).where(eq(agents.id, request.params.id));

          reply.send(await findAgent(db, request.params.id));
        },
      );

      // 不真删：事务里把助手和它名下所有码一起停用
      scope.delete<{ Params: { id: string } }>(
        "/agents/:id",
        { schema: { params: idParamsSchema } },
        async (request, reply) => {
          const existing = await findAgent(db, request.params.id);

          if (!existing) {
            reply.code(404).send({ error: "agent_not_found" });
            return;
          }

          await db.transaction(async (tx) => {
            await tx.update(agents).set({ status: "disabled" }).where(eq(agents.id, request.params.id));
            await tx
              .update(agentCodes)
              .set({ status: "disabled" })
              .where(eq(agentCodes.agentId, request.params.id));
          });

          reply.send(await findAgent(db, request.params.id));
        },
      );

      scope.get<{ Params: { id: string } }>(
        "/agents/:id/codes",
        { schema: { params: idParamsSchema } },
        async (request, reply) => {
          const existing = await findAgent(db, request.params.id);

          if (!existing) {
            reply.code(404).send({ error: "agent_not_found" });
            return;
          }

          reply.send(await listCodes(db, request.params.id));
        },
      );

      scope.post<{ Params: { id: string } }>(
        "/agents/:id/codes",
        { schema: { params: idParamsSchema, body: emptyBodySchema } },
        async (request, reply) => {
          const existing = await findAgent(db, request.params.id);

          if (!existing) {
            reply.code(404).send({ error: "agent_not_found" });
            return;
          }

          if (existing.status === "disabled") {
            reply.code(400).send({ error: "agent_disabled" });
            return;
          }

          const created = await insertCodeWithGeneratedId(db, request.params.id);

          if (!created) {
            reply.code(500).send({ error: "code_generation_failed" });
            return;
          }

          reply.code(201).send(created);
        },
      );

      scope.patch<{ Params: { codeId: string }; Body: UpdateCodeBody }>(
        "/codes/:codeId",
        { schema: { params: codeParamsSchema, body: updateCodeSchema } },
        async (request, reply) => {
          const { codeId } = request.params;

          const [code] = await db.select().from(agentCodes).where(eq(agentCodes.codeId, codeId));

          if (!code) {
            reply.code(404).send({ error: "code_not_found" });
            return;
          }

          const ownerForCode = await findAgent(db, code.agentId);
          if (!ownerForCode || ownerForCode.restaurantId !== DEFAULT_SEED_RESTAURANT_ID) {
            reply.code(404).send({ error: "code_not_found" });
            return;
          }

          // 助手停用中，它名下的码不能改回 active
          if (request.body.status === "active") {
            const owner = await findAgent(db, code.agentId);

            if (!owner || owner.status === "disabled") {
              reply.code(400).send({ error: "agent_disabled" });
              return;
            }
          }

          const [updated] = await db
            .update(agentCodes)
            .set({ status: request.body.status })
            .where(eq(agentCodes.codeId, codeId))
            .returning();

          reply.send(updated);
        },
      );

      // 二维码下载接口挂在同一个作用域里，自动继承上面的 token 校验
      registerQrRoutes(scope, { db, webBaseUrl });

      // C15a：呼叫服务员列表 / 已处理
      registerAdminStaffRoutes(scope, { db });

      // C15c：菜单管理
      registerAdminMenuRoutes(scope, { db });
      // C23c：后厨看板（逐道出餐）
      registerAdminKitchenRoutes(scope, { db });

      // C16b：桌位与二维码
      registerAdminTableRoutes(scope, { db, webBaseUrl });

      // C16c：店铺信息
      registerAdminRestaurantRoutes(scope, { db });

      // C16d：数据看板
      registerAdminStatsRoutes(scope, { db });

      // C16e：历史订单
      registerAdminHistoryRoutes(scope, { db });

      // C17b：对外凭证与调用日志
      registerAdminExternalOnScope(scope, db);

      // C17d：订位列表
      registerAdminReservationOnScope(scope, db);

      // C18e：影院场次 / 影票订单
      registerAdminCinemaOnScope(scope, db);

      // C20d：商场信息与入驻商家
      registerAdminMallOnScope(scope, db);

      scope.get<{
        Querystring: {
          restaurantId?: string;
          status?: AdminOrderStageFilter;
          q?: string;
          page?: number;
          pageSize?: number;
        };
      }>(
        "/orders",
        {
          schema: {
            querystring: {
              type: "object",
              additionalProperties: false,
              properties: {
                restaurantId: { type: "string", format: "uuid" },
                // C24d：筛选 / 搜索 / 分页（都不传时行为和以前一样）
                status: { type: "string", enum: [...ADMIN_ORDER_STAGE_FILTERS] },
                q: { type: "string", maxLength: 40 },
                page: { type: "integer", minimum: 1, maximum: 100000 },
                pageSize: { type: "integer", minimum: 1, maximum: 50 },
              },
            },
          },
        },
        async (request, reply) => {
          const { restaurantId, status, q, page, pageSize } = request.query;

          if (status === undefined && q === undefined && page === undefined && pageSize === undefined) {
            const kitchenOrders = await listKitchenOrders(db, { restaurantId, includePendingStaff: true });
            reply.send({ orders: kitchenOrders });
            return;
          }

          const result = await listAdminOrders(db, { restaurantId, status, q, page, pageSize });
          reply.send(result);
        },
      );

      scope.post<{
        Params: { orderId: string };
        Body: { status: "preparing" | "ready" | "served" };
      }>(
        "/orders/:orderId/progress",
        {
          schema: {
            params: {
              type: "object",
              required: ["orderId"],
              additionalProperties: false,
              properties: { orderId: { type: "string", format: "uuid" } },
            },
            body: {
              type: "object",
              required: ["status"],
              additionalProperties: false,
              properties: {
                status: { type: "string", enum: ["preparing", "ready", "served"] },
              },
            },
          },
        },
        async (request, reply) => {
          const result = await advanceOrderProgress(
            db,
            request.params.orderId,
            request.body.status,
          );

          if (result.status === "order_not_found") {
            reply.code(404).send({ error: "order_not_found" });
            return;
          }

          if (result.status === "invalid_transition") {
            reply.code(409).send({ error: "invalid_transition" });
            return;
          }

          if (result.status === "not_accepted") {
            reply.code(409).send({ error: "not_accepted" });
            return;
          }

          reply.send({ order: result.order });
        },
      );

      // C24c：店员手动点「接单」（只有后台口令能调，AI 工具没有这个能力）
      scope.post<{ Params: { orderId: string } }>(
        "/orders/:orderId/accept",
        {
          schema: {
            params: {
              type: "object",
              required: ["orderId"],
              additionalProperties: false,
              properties: { orderId: { type: "string", format: "uuid" } },
            },
          },
        },
        async (request, reply) => {
          // C24d：请求体必须为空（不接受任何字段）
          const body = request.body as unknown;
          if (
            body !== undefined &&
            body !== null &&
            !(typeof body === "object" && !Array.isArray(body) && Object.keys(body as object).length === 0)
          ) {
            reply.code(400).send({ error: "invalid_request" });
            return;
          }

          const result = await acceptOrder(db, request.params.orderId, DEFAULT_SEED_RESTAURANT_ID);

          if (result.status === "order_not_found") {
            reply.code(404).send({ error: "order_not_found" });
            return;
          }

          if (result.status !== "ok") {
            reply.code(409).send({ error: result.status });
            return;
          }

          reply.send({ order_id: result.order_id, accepted_at: result.accepted_at });
        },
      );

      // C24d：店员取消（必须带原因；后台界面先二次确认才发请求；AI / 外部接口没有这个能力）
      scope.post<{ Params: { orderId: string }; Body: { reason: string } }>(
        "/orders/:orderId/cancel",
        {
          schema: {
            params: {
              type: "object",
              required: ["orderId"],
              additionalProperties: false,
              properties: { orderId: { type: "string", format: "uuid" } },
            },
            body: {
              type: "object",
              required: ["reason"],
              additionalProperties: false,
              properties: { reason: { type: "string", minLength: 1, maxLength: 100 } },
            },
          },
        },
        async (request, reply) => {
          if (request.body.reason.trim() === "") {
            reply.code(400).send({ error: "invalid_request" });
            return;
          }

          const result = await cancelOrderByStaff(
            db,
            request.params.orderId,
            DEFAULT_SEED_RESTAURANT_ID,
            request.body.reason,
          );

          if (result.status === "order_not_found") {
            reply.code(404).send({ error: "order_not_found" });
            return;
          }

          if (result.status !== "ok") {
            reply.code(409).send({ error: result.status });
            return;
          }

          reply.send({ order_id: result.order_id, cancelled_at: result.cancelled_at });
        },
      );
    },
    { prefix: "/api/admin" },
  );
}
