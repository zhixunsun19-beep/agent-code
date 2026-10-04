import type { Db } from "@agent-code/db";
import type { FastifyInstance } from "fastify";

import { loadSessionContext } from "./conversation";
import { confirmDraftOrder, loadDraftOrder } from "./order";

/**
 * 故意不写 additionalProperties: false：请求里多塞的 total_cents / items / status
 * 一律忽略。确认只认网址里的 sessionId 和 orderId，价格只信数据库。
 */
const confirmBodySchema = {
  type: "object",
};

export function registerOrderRoutes(app: FastifyInstance, options: { db: Db }): void {
  const { db } = options;

  app.get<{ Params: { sessionId: string } }>(
    "/api/sessions/:sessionId/draft-order",
    async (request, reply) => {
      const result = await loadSessionContext(db, request.params.sessionId);

      if (result.status === "not_found") {
        reply.code(404).send({ error: "session_not_found" });
        return;
      }

      if (result.status === "disabled") {
        reply.code(410).send({ error: "code_disabled" });
        return;
      }

      const draft = await loadDraftOrder(db, result.context.sessionId);
      reply.send({ draft_order: draft });
    },
  );

  app.post<{ Params: { sessionId: string; orderId: string }; Body: Record<string, unknown> }>(
    "/api/sessions/:sessionId/orders/:orderId/confirm",
    { schema: { body: confirmBodySchema } },
    async (request, reply) => {
      const result = await loadSessionContext(db, request.params.sessionId);

      if (result.status === "not_found") {
        reply.code(404).send({ error: "session_not_found" });
        return;
      }

      if (result.status === "disabled") {
        reply.code(410).send({ error: "code_disabled" });
        return;
      }

      const confirmed = await confirmDraftOrder(db, result.context.sessionId, request.params.orderId);

      if (confirmed.status === "order_not_found") {
        reply.code(404).send({ error: "order_not_found" });
        return;
      }

      if (confirmed.status === "already_confirmed") {
        reply.code(409).send({ error: "already_confirmed" });
        return;
      }

      if (confirmed.status === "item_not_found") {
        reply.code(409).send({ error: "item_not_found", item_ids: confirmed.item_ids });
        return;
      }

      reply.send({ order: confirmed.order });
    },
  );
}
