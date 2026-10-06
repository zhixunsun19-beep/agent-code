import { staffRequests, tables, type Db } from "@agent-code/db";
import { and, asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { loadSessionContext } from "./conversation";

export type StaffRequestView = {
  id: string;
  status: "open" | "closed";
  type: "call_staff";
  created_at: string;
  resolved_at: string | null;
  already_open: boolean;
  message: string;
};

export type AdminStaffRequestRow = {
  id: string;
  table_label: string | null;
  created_at: string;
  type: "call_staff";
  status: "open";
};

const NOTE_CONTROL_CHARS =
  /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060-\u206F\uFEFF]/g;

/** 清洗可选备注：去控制字符、trim、最长 50 字；空则 null */
export function sanitizeStaffNote(raw: unknown): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }

  if (typeof raw !== "string") {
    return null;
  }

  const cleaned = raw.replace(NOTE_CONTROL_CHARS, "").trim().slice(0, 50);
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * 创建呼叫服务员请求（按钮与 call_staff 工具共用）。
 *
 * 桌号 / 餐厅**只从 session 取**；请求体里的 tableId / restaurantId 一律忽略。
 * 已有 open → 返回已有（already_open=true），不新建。
 */
export async function createStaffRequest(
  db: Db,
  sessionId: string,
  options: { note?: string | null } = {},
): Promise<
  | { status: "created"; request: StaffRequestView }
  | { status: "already_open"; request: StaffRequestView }
  | { status: "session_not_found" }
  | { status: "code_disabled" }
> {
  const context = await loadSessionContext(db, sessionId);

  if (context.status === "not_found") {
    return { status: "session_not_found" };
  }

  if (context.status === "disabled") {
    return { status: "code_disabled" };
  }

  const note = sanitizeStaffNote(options.note);

  const [existing] = await db
    .select({
      id: staffRequests.id,
      status: staffRequests.status,
      type: staffRequests.type,
      createdAt: staffRequests.createdAt,
      resolvedAt: staffRequests.resolvedAt,
    })
    .from(staffRequests)
    .where(and(eq(staffRequests.sessionId, sessionId), eq(staffRequests.status, "open")))
    .limit(1);

  if (existing) {
    return {
      status: "already_open",
      request: {
        id: existing.id,
        status: "open",
        type: "call_staff",
        created_at: existing.createdAt.toISOString(),
        resolved_at: existing.resolvedAt ? existing.resolvedAt.toISOString() : null,
        already_open: true,
        message: "已叫过，服务员正在来",
      },
    };
  }

  const [created] = await db
    .insert(staffRequests)
    .values({
      sessionId: context.context.sessionId,
      restaurantId: context.context.restaurantId,
      tableId: context.context.tableId,
      type: "call_staff",
      status: "open",
      note,
    })
    .returning({
      id: staffRequests.id,
      status: staffRequests.status,
      type: staffRequests.type,
      createdAt: staffRequests.createdAt,
      resolvedAt: staffRequests.resolvedAt,
    });

  if (!created) {
    throw new Error("staff request insert failed");
  }

  return {
    status: "created",
    request: {
      id: created.id,
      status: "open",
      type: "call_staff",
      created_at: created.createdAt.toISOString(),
      resolved_at: created.resolvedAt ? created.resolvedAt.toISOString() : null,
      already_open: false,
      message: "已呼叫服务员，请稍候",
    },
  };
}

/** 管理后台：只列 open，含桌号标签；不含 code_id */
export async function listOpenStaffRequests(db: Db): Promise<AdminStaffRequestRow[]> {
  const rows = await db
    .select({
      id: staffRequests.id,
      createdAt: staffRequests.createdAt,
      type: staffRequests.type,
      tableLabel: tables.label,
    })
    .from(staffRequests)
    .leftJoin(tables, eq(tables.id, staffRequests.tableId))
    .where(eq(staffRequests.status, "open"))
    .orderBy(asc(staffRequests.createdAt));

  return rows.map((row) => ({
    id: row.id,
    table_label: row.tableLabel ?? null,
    created_at: row.createdAt.toISOString(),
    type: "call_staff" as const,
    status: "open" as const,
  }));
}

/**
 * 标记已处理。已 closed → 幂等 200。
 * 不存在 → not_found。
 */
export async function resolveStaffRequest(
  db: Db,
  requestId: string,
): Promise<{ status: "resolved" | "already_closed" | "not_found" }> {
  const [row] = await db
    .select({ id: staffRequests.id, status: staffRequests.status })
    .from(staffRequests)
    .where(eq(staffRequests.id, requestId))
    .limit(1);

  if (!row) {
    return { status: "not_found" };
  }

  if (row.status === "closed") {
    return { status: "already_closed" };
  }

  await db
    .update(staffRequests)
    .set({ status: "closed", resolvedAt: new Date() })
    .where(eq(staffRequests.id, requestId));

  return { status: "resolved" };
}

const emptyBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {},
};

const createBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    // 允许客户端乱传桌号/餐厅，服务端忽略（防伪造）
    tableId: {},
    restaurantId: {},
    note: { type: "string", maxLength: 50 },
  },
};

/** 顾客侧：POST /api/sessions/:sessionId/staff-requests */
export function registerStaffRoutes(app: FastifyInstance, options: { db: Db }): void {
  const { db } = options;

  app.post<{ Params: { sessionId: string }; Body: Record<string, unknown> }>(
    "/api/sessions/:sessionId/staff-requests",
    { schema: { body: createBodySchema } },
    async (request, reply) => {
      // tableId / restaurantId 即便传入也完全忽略，只从 session 解析
      const note =
        typeof request.body?.note === "string" ? request.body.note : undefined;

      const result = await createStaffRequest(db, request.params.sessionId, { note });

      if (result.status === "session_not_found") {
        reply.code(404).send({ error: "session_not_found" });
        return;
      }

      if (result.status === "code_disabled") {
        reply.code(410).send({ error: "code_disabled" });
        return;
      }

      if (result.status === "already_open") {
        reply.code(200).send({ request: result.request });
        return;
      }

      reply.code(201).send({ request: result.request });
    },
  );
}

/** 管理侧：列表 + 已处理（挂在 /api/admin 作用域内，继承 Bearer） */
export function registerAdminStaffRoutes(
  scope: FastifyInstance,
  options: { db: Db },
): void {
  const { db } = options;

  scope.get("/staff-requests", async (_request, reply) => {
    reply.send({ requests: await listOpenStaffRequests(db) });
  });

  scope.post<{ Params: { id: string } }>(
    "/staff-requests/:id/resolve",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          additionalProperties: false,
          properties: { id: { type: "string", format: "uuid" } },
        },
        body: emptyBodySchema,
      },
    },
    async (request, reply) => {
      const result = await resolveStaffRequest(db, request.params.id);

      if (result.status === "not_found") {
        reply.code(404).send({ error: "staff_request_not_found" });
        return;
      }

      reply.code(200).send({ ok: true, already_closed: result.status === "already_closed" });
    },
  );
}

/** 测试/调试：按会话查 open 条数 */
export async function countOpenStaffRequests(db: Db, sessionId: string): Promise<number> {
  const rows = await db
    .select({ id: staffRequests.id })
    .from(staffRequests)
    .where(and(eq(staffRequests.sessionId, sessionId), eq(staffRequests.status, "open")));

  return rows.length;
}
