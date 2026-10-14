import type { Db } from "@agent-code/db";
import type { FastifyInstance } from "fastify";

import { loadSessionContext } from "./conversation";
import {
  cancelOrderByCustomer,
  confirmDraftOrder,
  loadCustomerOrderView,
  loadCancelledOrders,
  loadSessionOrderStatus,
  loadSubmittedOrders,
  replaceDraftFromCart,
  submitOrder,
  type CartLineArg,
} from "./order";

/**
 * C24a：顾客页购物车「去下单」的请求体规则。**每一层 additionalProperties: false，没有任何价格字段**——
 * 带 price_cents / unit_price_cents / total_cents / status 之类一律 400。
 */
const CART_ITEMS_BODY_SCHEMA = {
  type: "object",
  required: ["items"],
  additionalProperties: false,
  properties: {
    party_size: { type: "integer", minimum: 1, maximum: 20 },
    items: {
      type: "array",
      minItems: 1,
      maxItems: 20,
      items: {
        type: "object",
        required: ["item_id", "quantity"],
        additionalProperties: false,
        properties: {
          item_id: { type: "string", minLength: 1, maxLength: 64 },
          quantity: { type: "integer", minimum: 1, maximum: 10 },
          variant_id: { type: "string", minLength: 1, maxLength: 64 },
          spice_level: { type: "integer", minimum: 0, maximum: 3 },
          addon_ids: {
            type: "array",
            maxItems: 5,
            uniqueItems: true,
            items: { type: "string", minLength: 1, maxLength: 64 },
          },
          // 超过 50 字直接 400（不偷偷截断）；控制字符和 < > 由服务器清洗
          note: { type: "string", maxLength: 50 },
        },
      },
    },
  },
} as const;

/** 确认/提交请求体只能是「没带内容」或正好是 {}；带任何字段都不行（价格、菜品、状态一律不由客户端说了算） */
function isEmptyConfirmBody(body: unknown): boolean {
  if (body === undefined) {
    return true;
  }

  return (
    typeof body === "object" &&
    body !== null &&
    !Array.isArray(body) &&
    Object.keys(body).length === 0
  );
}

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

      const now = new Date();
      const draftOrder = await loadCustomerOrderView(db, result.context.sessionId, now);
      const submittedOrders = await loadSubmittedOrders(db, result.context.sessionId, now);
      const cancelledOrders = await loadCancelledOrders(db, result.context.sessionId, now);
      reply.send({ draft_order: draftOrder, submitted_orders: submittedOrders, cancelled_orders: cancelledOrders });
    },
  );

  // C24c：顾客订单状态页 —— 只读；按 sessionId 校验，别桌 / 随机 / 非 uuid / 草稿一律 404
  app.get<{ Params: { sessionId: string; orderId: string } }>(
    "/api/sessions/:sessionId/orders/:orderId",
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

      const order = await loadSessionOrderStatus(db, result.context.sessionId, request.params.orderId);

      if (!order) {
        reply.code(404).send({ error: "order_not_found" });
        return;
      }

      reply.send({ order });
    },
  );

  // C24a：顾客页购物车 → 建草稿 / 整单替换草稿（不是正式单，顾客还要点「确认下单」）
  app.post<{
    Params: { sessionId: string };
    Body: { items: CartLineArg[]; party_size?: number };
  }>(
    "/api/sessions/:sessionId/draft-order/items",
    {
      schema: { body: CART_ITEMS_BODY_SCHEMA },
      // 自己回 400 invalid_request，和本文件其它接口的错误形状一致
      attachValidation: true,
    },
    async (request, reply) => {
      if (request.validationError) {
        reply.code(400).send({ error: "invalid_request" });
        return;
      }

      const result = await loadSessionContext(db, request.params.sessionId);

      if (result.status === "not_found") {
        reply.code(404).send({ error: "session_not_found" });
        return;
      }

      if (result.status === "disabled") {
        reply.code(410).send({ error: "code_disabled" });
        return;
      }

      const outcome = await replaceDraftFromCart(db, result.context, {
        items: request.body.items,
        ...(request.body.party_size !== undefined ? { party_size: request.body.party_size } : {}),
      });

      if (outcome.status === "ok") {
        reply.send({ order: outcome.order });
        return;
      }

      if (outcome.status === "invalid_request") {
        reply.code(400).send({ error: "invalid_request" });
        return;
      }

      if (outcome.status === "order_locked") {
        reply.code(409).send({ error: "order_locked" });
        return;
      }

      reply.code(409).send({ error: outcome.status, details: outcome.details ?? null });
    },
  );

  app.post<{ Params: { sessionId: string; orderId: string }; Body: unknown }>(
    "/api/sessions/:sessionId/orders/:orderId/confirm",
    async (request, reply) => {
      if (!isEmptyConfirmBody(request.body)) {
        reply.code(400).send({ error: "invalid_request" });
        return;
      }

      const result = await loadSessionContext(db, request.params.sessionId);

      if (result.status === "not_found") {
        reply.code(404).send({ error: "session_not_found" });
        return;
      }

      if (result.status === "disabled") {
        reply.code(410).send({ error: "code_disabled" });
        return;
      }

      // C23d：顾客页会带 X-Recap-Version；老调用不带，行为不变（空串按没带处理）
      const rawRecapVersion = request.headers["x-recap-version"];
      const recapVersion =
        typeof rawRecapVersion === "string" && rawRecapVersion.trim() !== ""
          ? rawRecapVersion.trim()
          : undefined;

      const confirmed = await confirmDraftOrder(
        db,
        result.context.sessionId,
        request.params.orderId,
        { restaurantOpen: result.context.isOpen, ...(recapVersion ? { recapVersion } : {}) },
      );

      if (confirmed.status === "order_not_found") {
        reply.code(404).send({ error: "order_not_found" });
        return;
      }

      if (confirmed.status === "recap_stale") {
        reply.code(409).send({ error: "recap_stale" });
        return;
      }

      if (confirmed.status === "already_confirmed") {
        reply.code(409).send({ error: "already_confirmed" });
        return;
      }

      if (confirmed.status === "order_cancelled") {
        reply.code(409).send({ error: "order_cancelled" });
        return;
      }

      if (confirmed.status === "order_already_confirmed") {
        reply.code(409).send({ error: "order_already_confirmed" });
        return;
      }

      if (confirmed.status === "confirm_pending") {
        reply.code(409).send({ error: "confirm_pending" });
        return;
      }

      if (confirmed.status === "restaurant_closed") {
        reply.code(409).send({ error: "restaurant_closed" });
        return;
      }

      if (confirmed.status === "item_unavailable") {
        reply.code(409).send({ error: "item_unavailable", item_ids: confirmed.item_ids });
        return;
      }

      if (confirmed.status === "price_changed") {
        reply.code(409).send({ error: "price_changed", item_ids: confirmed.item_ids });
        return;
      }

      // C23b：确认那一刻有菜卖完 / 份数不够 —— 整单没成，份数一份没扣
      if (confirmed.status === "sold_out") {
        reply.code(409).send({
          error: "sold_out",
          items: confirmed.items,
          alternatives: confirmed.alternatives,
        });
        return;
      }

      reply.send({ order: confirmed.order });
    },
  );

  app.post<{ Params: { sessionId: string; orderId: string }; Body: unknown }>(
    "/api/sessions/:sessionId/orders/:orderId/submit",
    async (request, reply) => {
      if (!isEmptyConfirmBody(request.body)) {
        reply.code(400).send({ error: "invalid_request" });
        return;
      }

      const result = await loadSessionContext(db, request.params.sessionId);

      if (result.status === "not_found") {
        reply.code(404).send({ error: "session_not_found" });
        return;
      }

      if (result.status === "disabled") {
        reply.code(410).send({ error: "code_disabled" });
        return;
      }

      const submitted = await submitOrder(
        db,
        result.context.sessionId,
        request.params.orderId,
        new Date(),
        { restaurantOpen: result.context.isOpen },
      );

      if (submitted.status === "order_not_found") {
        reply.code(404).send({ error: "order_not_found" });
        return;
      }

      if (submitted.status === "already_submitted") {
        reply.code(409).send({ error: "already_submitted" });
        return;
      }

      if (submitted.status === "order_cancelled") {
        reply.code(409).send({ error: "order_cancelled" });
        return;
      }

      if (submitted.status === "order_draft") {
        reply.code(409).send({ error: "order_draft" });
        return;
      }

      if (submitted.status === "restaurant_closed") {
        reply.code(409).send({ error: "restaurant_closed" });
        return;
      }

      reply.send({ order: submitted.order });
    },
  );

  // C23d：顾客点「确认取消」—— 只有这条路真的取消（AI 只能发起取消请求）
  app.post<{ Params: { sessionId: string; orderId: string }; Body: unknown }>(
    "/api/sessions/:sessionId/orders/:orderId/cancel",
    async (request, reply) => {
      if (!isEmptyConfirmBody(request.body)) {
        reply.code(400).send({ error: "invalid_request" });
        return;
      }

      const result = await loadSessionContext(db, request.params.sessionId);

      if (result.status === "not_found") {
        reply.code(404).send({ error: "session_not_found" });
        return;
      }

      if (result.status === "disabled") {
        reply.code(410).send({ error: "code_disabled" });
        return;
      }

      const cancelled = await cancelOrderByCustomer(
        db,
        result.context.sessionId,
        request.params.orderId,
      );

      if (cancelled.status === "order_not_found") {
        reply.code(404).send({ error: "order_not_found" });
        return;
      }

      if (cancelled.status === "order_cancelled") {
        reply.code(409).send({ error: "order_cancelled" });
        return;
      }

      if (cancelled.status === "order_locked") {
        reply.code(409).send({ error: "order_locked" });
        return;
      }

      reply.send({ order: cancelled.order });
    },
  );
}
