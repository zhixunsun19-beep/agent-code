import { resolveCode } from "@agent-code/agent-resolver";
import { sessions, type Db } from "@agent-code/db";
import type { FastifyInstance } from "fastify";

type CreateSessionBody = {
  codeId: string;
};

/**
 * 故意**不写** additionalProperties: false：请求里多塞的 restaurantId / tableId 之类
 * 字段按「忽略」处理，不报 400。下面只读 codeId，其余一概不用。
 */
const createSessionSchema = {
  type: "object",
  required: ["codeId"],
  properties: { codeId: { type: "string" } },
};

/** 公开接口：顾客扫码就能建会话，不带管理 token */
export function registerSessionRoutes(app: FastifyInstance, options: { db: Db }): void {
  const { db } = options;

  app.post<{ Body: CreateSessionBody }>(
    "/api/sessions",
    { schema: { body: createSessionSchema } },
    async (request, reply) => {
      const result = await resolveCode(db, request.body.codeId);

      if (result.status === "not_found") {
        reply.code(404).send({ error: "code_not_found" });
        return;
      }

      if (result.status === "disabled") {
        reply.code(410).send({ error: "code_disabled" });
        return;
      }

      // 餐厅、桌子、助手全部以查到的为准 —— 客户端传什么都不信
      const [created] = await db
        .insert(sessions)
        .values({
          agentId: result.data.agent.id,
          restaurantId: result.data.restaurant.id,
          tableId: result.data.table?.id ?? null,
          agentCodeId: result.codeRowId,
        })
        .returning({ id: sessions.id });

      if (!created) {
        reply.code(500).send({ error: "internal_error" });
        return;
      }

      reply.code(201).send({ sessionId: created.id });
    },
  );
}
