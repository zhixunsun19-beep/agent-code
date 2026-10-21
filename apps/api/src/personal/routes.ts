/**
 * 至洵个人 Agent 的 HTTP 入口（C22a）。
 * 听需求、查商场、排时间、出方案全部复用 planner（经 assistant 路由注册器），不复制一份。
 * 调商家只走公开接口和自己的凭证。
 */

import path from "node:path";

import { externalClients, type Db } from "@agent-code/db";
import type { ChatModel } from "@agent-code/agent-core";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { registerAssistantPlanRoutes } from "../assistant/plan-routes";
import { registerAssistantRoutes } from "../assistant/routes";
import {
  getCinemaCard,
  getMyTicketOrder,
  getShowtimeSeatMapForCustomer,
  holdSeatsForCustomer,
  listCinemaFilmsWithShowtimes,
  listMyTicketOrders,
  requestRefundForCustomer,
} from "../cinema-browse";
import { beijingYmd } from "../beijing-time";
import { getConversationOptions } from "../planner/conversation-state";
import { hydrateConversation, loadStoredConversation } from "../planner/conversation-store";
import { buildAssistantHttpClient } from "../assistant/tools";
import { resolveExternalClient } from "../external-auth";
import {
  deleteCompanion,
  deleteMemory,
  loadProfile,
  preparePersonalTurn,
  saveProfile,
} from "./profile";
import { creditTicketRefund, openTicketPayment, payDraftWithCinema, syncRefundsForClient } from "./ticket-pay";
import { filterPlansByBalance, loadPaymentPreview, loadWallet } from "./wallet";
import { PERSONAL_AGENT_DEFAULT_NAME, PERSONAL_TOKEN_MISSING_HINT, readPersonalToken } from "./token";
import {
  PERSONAL_MALL_ASK_VIA,
  buildMessageSendPayload,
  flattenMallMessageSend,
  parseMallAgentIdFromCard,
  visitorScopedContextId,
} from "./mall-message-send";

export type PersonalRoutesOptions = {
  chatModel: ChatModel;
  apiBaseUrl: string;
  db: Db;
  /** 商家确认页仍在商场 web（默认 3000） */
  webBaseUrl?: string;
  /** 个人 Agent 自己的页面根（默认 3002） */
  personalWebBaseUrl?: string;
  repoRoot?: string;
  fetchImpl?: typeof fetch;
  clientTokenOverride?: string | null;
  now?: () => Date;
  modelTimeoutMs?: number;
  merchantTimeoutMs?: number;
  totalTimeoutMs?: number;
};

function resolveRepoRoot(explicit?: string): string {
  if (explicit) return explicit;
  return path.resolve(process.cwd(), "../..");
}

export function registerPersonalRoutes(app: FastifyInstance, options: PersonalRoutesOptions): void {
  const repoRoot = resolveRepoRoot(options.repoRoot);
  const personalWeb = (options.personalWebBaseUrl ?? "http://localhost:3002").replace(/\/$/, "");
  const readToken = () => readPersonalToken({ repoRoot, env: process.env });

  const shared = {
    chatModel: options.chatModel,
    apiBaseUrl: options.apiBaseUrl,
    db: options.db,
    webBaseUrl: options.webBaseUrl ?? "http://localhost:3000",
    repoRoot,
    fetchImpl: options.fetchImpl,
    clientTokenOverride: options.clientTokenOverride,
    now: options.now,
    routePrefix: "/api/personal",
    planPublicBase: `${personalWeb}/plan`,
    readToken,
    missingTokenMessage: PERSONAL_TOKEN_MISSING_HINT,
  };

  registerAssistantRoutes(app, {
    ...shared,
    modelTimeoutMs: options.modelTimeoutMs,
    merchantTimeoutMs: options.merchantTimeoutMs,
    totalTimeoutMs: options.totalTimeoutMs,
    // 前端有方案卡片：文字只写结论，细节不重复
    planReplyStyle: "cards",
    augmentTurn: async (input) => {
      const token = options.clientTokenOverride ?? readToken().token;
      if (!token) return null;
      const auth = await resolveExternalClient(options.db, `Bearer ${token}`);
      if (!auth.ok) return null;
      return preparePersonalTurn(options.db, auth.client.id, input);
    },
    adjustPlans: async (input) => {
      const token = options.clientTokenOverride ?? readToken().token;
      if (!token) return input;
      const auth = await resolveExternalClient(options.db, `Bearer ${token}`);
      if (!auth.ok) return input;
      return filterPlansByBalance(options.db, auth.client.id, input);
    },
  });
  registerAssistantPlanRoutes(app, {
    ...shared,
    onTicketObserved: async (observed) => {
      if (
        observed.status.ticket_status === "refunded" &&
        observed.status.refund_cents &&
        observed.status.refund_cents > 0
      ) {
        await creditTicketRefund(options.db, observed.clientId, {
          ticketOrderId: observed.ticketOrderId,
          refundCents: observed.status.refund_cents,
        });
      }
    },
  });


  /**
   * C29b：连接页发现商场 Card。服务端转发 `/.well-known/agent-card.json`，
   * 失败明确返回，不静默改走内部捷径。
   */
  app.get("/api/personal/mall-card", async (_request, reply) => {
    const cardRes = await app.inject({
      method: "GET",
      url: "/.well-known/agent-card.json",
    });
    if (cardRes.statusCode !== 200) {
      reply.code(cardRes.statusCode === 404 ? 404 : 502).send({
        error: "mall_card_unavailable",
        message: "商场名片暂时读不到，没有改走内部捷径",
      });
      return;
    }
    reply.send(cardRes.json());
  });

  /**
   * C29a：个人演示主路径 —— 同源 BFF 转发到商场 `POST …/message:send`。
   * 禁止再直接 runMallAsk；鉴权 / 限流 / skill=message:send 日志都走 C28c。
   */
  app.post<{ Body: { question?: string; session_id?: string } }>(
    "/api/personal/mall-ask",
    {
      schema: {
        body: {
          type: "object",
          required: ["question"],
          additionalProperties: false,
          properties: {
            question: { type: "string", minLength: 1, maxLength: 200 },
            /** C28a / C29c：可选会话标识，转成 message:send 的 contextId */
            session_id: { type: "string", pattern: "^[A-Za-z0-9_-]{8,64}$" },
          },
        },
      },
    },
    async (request, reply) => {
      const resolved = options.clientTokenOverride
        ? { token: options.clientTokenOverride, hint: null as string | null }
        : readToken();
      if (!resolved.token) {
        reply.code(503).send({ error: "token_missing", hint: resolved.hint });
        return;
      }

      const cardRes = await app.inject({
        method: "GET",
        url: "/.well-known/agent-card.json",
      });
      if (cardRes.statusCode !== 200) {
        reply.code(502).send({
          error: "mall_card_unavailable",
          message: "商场名片暂时读不到，没有改走内部捷径",
        });
        return;
      }
      const mallAgentId = parseMallAgentIdFromCard(cardRes.json());
      if (!mallAgentId) {
        reply.code(502).send({
          error: "mall_card_unavailable",
          message: "商场名片里没有提问入口",
        });
        return;
      }

      const question = String(request.body.question ?? "").trim();
      const contextId = visitorScopedContextId(request.ip, request.body.session_id);
      const forwarded = await app.inject({
        method: "POST",
        url: `/api/agents/${mallAgentId}/message:send`,
        headers: {
          authorization: `Bearer ${resolved.token}`,
          "content-type": "application/json",
        },
        remoteAddress: request.ip,
        payload: buildMessageSendPayload(question, contextId),
      });

      if (forwarded.statusCode !== 200) {
        const errBody = (() => {
          try {
            return forwarded.json() as Record<string, unknown>;
          } catch {
            return { error: "upstream_error" };
          }
        })();
        reply.code(forwarded.statusCode).send(errBody);
        return;
      }

      const flat = flattenMallMessageSend(forwarded.json());
      reply.send({
        via: PERSONAL_MALL_ASK_VIA,
        mall_agent_id: mallAgentId,
        ...(request.body.session_id ? { session_id: request.body.session_id } : {}),
        reply: flat.reply,
        answer: flat.answer,
        merchants: flat.merchants,
        followups: flat.followups,
        rejected_tools: flat.rejected_tools,
        ...(flat.needs_clarification ? { needs_clarification: true } : {}),
        ...(flat.resolved_merchant ? { resolved_merchant: flat.resolved_merchant } : {}),
        ...(flat.asked_shop ? { asked_shop: flat.asked_shop } : {}),
        ...(flat.asked_shops ? { asked_shops: flat.asked_shops } : {}),
        ...(flat.shop_qa ? { shop_qa: flat.shop_qa } : {}),
        ...(flat.truncated_questions ? { truncated_questions: true } : {}),
        ...(flat.compare_blocks ? { compare_blocks: flat.compare_blocks } : {}),
        ...(flat.difference_summary ? { difference_summary: flat.difference_summary } : {}),
        contextId: flat.contextId,
        message: flat.message,
      });
    },
  );

  function httpClient(token: string, traceId: string) {
    return buildAssistantHttpClient({
      apiBaseUrl: options.apiBaseUrl,
      clientToken: token,
      traceId,
      fetchImpl: options.fetchImpl,
    });
  }

  app.get("/api/personal/identity", async () => {
    const resolved = options.clientTokenOverride
      ? { token: options.clientTokenOverride, hint: null as string | null }
      : readToken();
    if (!resolved.token) {
      return {
        name: PERSONAL_AGENT_DEFAULT_NAME,
        token_ready: false,
        hint: resolved.hint,
      };
    }
    const auth = await resolveExternalClient(options.db, `Bearer ${resolved.token}`);
    if (!auth.ok) {
      return {
        name: PERSONAL_AGENT_DEFAULT_NAME,
        token_ready: false,
        hint: "凭证无效或已停用",
      };
    }
    return { name: auth.client.name, token_ready: true, hint: null };
  });

  app.post<{ Body: { name?: string } }>(
    "/api/personal/identity",
    {
      schema: {
        body: {
          type: "object",
          required: ["name"],
          additionalProperties: false,
          properties: {
            name: { type: "string", minLength: 1, maxLength: 40 },
          },
        },
      },
    },
    async (request, reply) => {
      const token = options.clientTokenOverride ?? readToken().token;
      if (!token) {
        reply.code(503).send({
          error: "assistant_token_missing",
          message: PERSONAL_TOKEN_MISSING_HINT,
        });
        return;
      }
      const auth = await resolveExternalClient(options.db, `Bearer ${token}`);
      if (!auth.ok) {
        reply.code(401).send({ error: "unauthorized" });
        return;
      }
      const name = String(request.body.name ?? "").trim();
      await options.db
        .update(externalClients)
        .set({ name })
        .where(eq(externalClients.id, auth.client.id));
      reply.send({ name });
    },
  );

  async function requireClient(reply: { code: (status: number) => { send: (body: unknown) => void } }) {
    const token = options.clientTokenOverride ?? readToken().token;
    if (!token) {
      reply.code(503).send({
        error: "assistant_token_missing",
        message: PERSONAL_TOKEN_MISSING_HINT,
      });
      return null;
    }
    const auth = await resolveExternalClient(options.db, `Bearer ${token}`);
    if (!auth.ok) {
      reply.code(401).send({ error: "unauthorized" });
      return null;
    }
    return auth.client;
  }

  app.get("/api/personal/profile", async (_request, reply) => {
    const client = await requireClient(reply);
    if (!client) return;
    reply.send(await loadProfile(options.db, client.id));
  });

  app.put<{
    Body: {
      display_name?: string | null;
      phone?: string | null;
      dietary?: string | null;
      taste?: string | null;
      default_budget_yuan?: number | null;
      onboarded?: boolean;
      companions?: Array<{ label?: string | null; dietary?: string | null }>;
    };
  }>(
    "/api/personal/profile",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            display_name: { type: ["string", "null"], maxLength: 40 },
            phone: { type: ["string", "null"], maxLength: 20 },
            dietary: { type: ["string", "null"], maxLength: 200 },
            taste: { type: ["string", "null"], maxLength: 200 },
            default_budget_yuan: { type: ["integer", "null"], minimum: 0, maximum: 1000000 },
            onboarded: { type: "boolean" },
            companions: {
              type: "array",
              maxItems: 10,
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
                  label: { type: ["string", "null"], maxLength: 40 },
                  dietary: { type: ["string", "null"], maxLength: 200 },
                },
              },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const client = await requireClient(reply);
      if (!client) return;
      const saved = await saveProfile(options.db, client.id, request.body);
      reply.send(saved);
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/personal/memories/:id",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
      },
    },
    async (request, reply) => {
      const client = await requireClient(reply);
      if (!client) return;
      const ok = await deleteMemory(options.db, client.id, request.params.id);
      if (!ok) {
        reply.code(404).send({ error: "memory_not_found" });
        return;
      }
      reply.send({ ok: true });
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/personal/companions/:id",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
      },
    },
    async (request, reply) => {
      const client = await requireClient(reply);
      if (!client) return;
      const ok = await deleteCompanion(options.db, client.id, request.params.id);
      if (!ok) {
        reply.code(404).send({ error: "companion_not_found" });
        return;
      }
      reply.send({ ok: true });
    },
  );

  /** 刷新页面后恢复对话：聊天记录（含当轮方案卡片）+ 当前条件。只读。 */
  app.get<{ Params: { id: string } }>(
    "/api/personal/conversations/:id",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", minLength: 1, maxLength: 80 } },
        },
      },
    },
    async (request, reply) => {
      const client = await requireClient(reply);
      if (!client) return;
      const loaded = await loadStoredConversation(options.db, request.params.id, client.id);
      if (!loaded) {
        reply.code(404).send({ error: "conversation_not_found" });
        return;
      }
      await hydrateConversation(options.db, request.params.id, client.id);
      reply.send({
        conversation_id: loaded.id,
        messages: loaded.messages,
        requirements: loaded.state.requirements ?? null,
        has_options: getConversationOptions(loaded.id).length > 0,
        updated_at: loaded.updatedAt.toISOString(),
      });
    },
  );

  app.get("/api/personal/wallet", async (_request, reply) => {
    const client = await requireClient(reply);
    if (!client) return;
    const token = options.clientTokenOverride ?? readToken().token;
    if (token) {
      await syncRefundsForClient(
        options.db,
        client.id,
        httpClient(token, `wallet-${client.id}`),
      );
    }
    reply.send(await loadWallet(options.db, client.id));
  });

  app.get<{ Params: { id: string } }>(
    "/api/personal/payments/:id",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
      },
    },
    async (request, reply) => {
      const client = await requireClient(reply);
      if (!client) return;
      const preview = await loadPaymentPreview(options.db, client.id, request.params.id);
      if (!preview) {
        reply.code(404).send({ error: "payment_not_found" });
        return;
      }
      reply.send(preview);
    },
  );

  app.post<{ Params: { id: string }; Body: { amount_cents?: number } }>(
    "/api/personal/payments/:id/confirm",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object",
          additionalProperties: true,
          properties: {
            amount_cents: { type: "integer" },
          },
        },
      },
    },
    async (request, reply) => {
      const client = await requireClient(reply);
      if (!client) return;
      const token = options.clientTokenOverride ?? readToken().token;
      if (!token) {
        reply.code(503).send({
          error: "assistant_token_missing",
          message: PERSONAL_TOKEN_MISSING_HINT,
        });
        return;
      }
      const result = await payDraftWithCinema(
        options.db,
        client.id,
        request.params.id,
        httpClient(token, `pay-${request.params.id}`),
      );
      if (!result.ok) {
        const status =
          result.error === "not_found" ? 404 : result.error === "price_changed" ? 409 : 409;
        reply.code(status).send({
          error: result.error,
          message:
            result.message ??
            (result.error === "insufficient_balance"
              ? "余额不够，没有扣款"
              : result.error === "price_changed"
                ? "价格变了，请重新打开付款页"
                : "付款失败"),
        });
        return;
      }
      reply.send({
        ok: true,
        created: result.created,
        balance_cents: result.balance_cents,
        amount_cents: result.amount_cents,
        currency: "虚拟币",
      });
    },
  );

  app.post<{ Body: { ticket_order_id?: string } }>(
    "/api/personal/ticket-payments",
    {
      schema: {
        body: {
          type: "object",
          required: ["ticket_order_id"],
          additionalProperties: false,
          properties: {
            ticket_order_id: { type: "string", format: "uuid" },
          },
        },
      },
    },
    async (request, reply) => {
      const client = await requireClient(reply);
      if (!client) return;
      const token = options.clientTokenOverride ?? readToken().token;
      if (!token) {
        reply.code(503).send({
          error: "assistant_token_missing",
          message: PERSONAL_TOKEN_MISSING_HINT,
        });
        return;
      }
      const opened = await openTicketPayment(
        options.db,
        client.id,
        String(request.body.ticket_order_id),
        httpClient(token, `open-pay-${request.body.ticket_order_id}`),
      );
      if (!opened.ok) {
        reply.code(409).send({ error: opened.error });
        return;
      }
      reply.send({
        id: opened.id,
        amount_cents: opened.amount_cents,
        pay_url: `${personalWeb}/pay/${opened.id}`,
        currency: "虚拟币",
      });
    },
  );

  // ── C25a 顾客逛影院（只读）────────────────────────────────────────────
  // 放在 personal 下、复用 requireClient：这样「我的票 / 付款页 / 钱包」是同一个人。
  // 全部只读，不接受任何价格字段，不产生订单；聊天工具白名单里**不注册**（见 tools.ts）。

  /** 影院名片：名字、地址、头图 */
  app.get<{ Params: { cinemaId: string } }>(
    "/api/personal/cinema/:cinemaId",
    {
      schema: {
        params: {
          type: "object",
          required: ["cinemaId"],
          properties: { cinemaId: { type: "string", format: "uuid" } },
        },
      },
    },
    async (request, reply) => {
      const client = await requireClient(reply);
      if (!client) return;
      const result = await getCinemaCard(options.db, request.params.cinemaId);
      if (result.status !== 200) {
        reply.code(result.status).send(result.body);
        return;
      }
      reply.send(result.body);
    },
  );

  /** 上映影片 + 当天场次（含 sale_state、服务器算的起价、剩余座位） */
  app.get<{ Params: { cinemaId: string }; Querystring: { date?: string } }>(
    "/api/personal/cinema/:cinemaId/films",
    {
      schema: {
        params: {
          type: "object",
          required: ["cinemaId"],
          properties: { cinemaId: { type: "string", format: "uuid" } },
        },
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { date: { type: "string", maxLength: 10 } },
        },
      },
    },
    async (request, reply) => {
      const client = await requireClient(reply);
      if (!client) return;
      // date 缺省 = 今天（北京时间）；非法格式 → 400
      const result = await listCinemaFilmsWithShowtimes(options.db, {
        cinemaId: request.params.cinemaId,
        date: request.query.date ?? beijingYmd(options.now?.() ?? new Date()),
        now: options.now?.() ?? new Date(),
      });
      if (result.status !== 200) {
        reply.code(result.status).send(result.body);
        return;
      }
      reply.send(result.body);
    },
  );

  // ── C25b 看座位图 + 锁座 ─────────────────────────────────────────────

  /** 场次座位图：可选/已售/别人锁着/我锁着/情侣/无障碍/不可售 + 图例 + 售卖状态 */
  app.get<{ Params: { showtimeId: string } }>(
    "/api/personal/cinema/showtimes/:showtimeId/seats",
    {
      schema: {
        params: {
          type: "object",
          required: ["showtimeId"],
          properties: { showtimeId: { type: "string", format: "uuid" } },
        },
      },
    },
    async (request, reply) => {
      const client = await requireClient(reply);
      if (!client) return;
      const result = await getShowtimeSeatMapForCustomer(options.db, {
        showtimeId: request.params.showtimeId,
        clientId: client.id,
        now: options.now?.() ?? new Date(),
      });
      if (result.status !== 200) {
        reply.code(result.status).send(result.body);
        return;
      }
      reply.send(result.body);
    },
  );

  /**
   * 锁座。
   *
   * 安全底线：
   * - body `additionalProperties: false` 且只允许 seats / ticket_types
   *   → **带任何价格字段（total_cents / price_cents / unit_price_cents…）一律 400**，
   *   就算攻击者绕过前端直接打接口也一样。
   * - 总价只由 cinema-tickets.holdSeats 里的计价函数算，绝不采用请求里的价格。
   * - 情侣座成对 / 不留孤座 / 已开场 / 已停售 全部由服务器拒，返回中文原因。
   * - 并发撞座：数据库部分唯一索引（ticket_seats）兜底 → 409 seat_taken，不是 500。
   */
  app.post<{ Params: { showtimeId: string }; Body: { seats?: string[]; ticket_types?: string[] } }>(
    "/api/personal/cinema/showtimes/:showtimeId/hold",
    {
      schema: {
        params: {
          type: "object",
          required: ["showtimeId"],
          properties: { showtimeId: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object",
          required: ["seats"],
          // 关键：多余字段（含价格）一律 400，不静默丢弃
          additionalProperties: false,
          properties: {
            seats: {
              type: "array",
              minItems: 1,
              maxItems: 6,
              items: { type: "string", pattern: "^[A-Za-z]{1,2}[0-9]{1,2}$" },
            },
            ticket_types: {
              type: "array",
              minItems: 1,
              maxItems: 6,
              items: { type: "string", enum: ["adult", "student", "child"] },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const client = await requireClient(reply);
      if (!client) return;

      const now = options.now?.() ?? new Date();

      // 联系方式取个人资料，不额外收顾客输入（holdSeats 要求非空）
      const profile = await loadProfile(options.db, client.id);
      const contactName = profile.display_name?.trim();
      const contactPhone = profile.phone?.trim();
      if (!contactName || !contactPhone) {
        reply.code(409).send({
          error: "profile_incomplete",
          message: "请先在「我的资料」里填好姓名和手机号再选座",
        });
        return;
      }

      const result = await holdSeatsForCustomer(options.db, {
        showtimeId: request.params.showtimeId,
        clientId: client.id,
        seats: (request.body.seats ?? []).map((s) => String(s)),
        ticketTypes: request.body.ticket_types,
        contactName,
        contactPhone,
        webBaseUrl: options.webBaseUrl ?? "http://localhost:3000",
        now,
      });

      reply.code(result.status).send(result.body);
    },
  );

  // ── C25c 我的电影票（只读）─────────────────────────────────────────
  // 归属靠 source_client_id；别人的票一律 404（不暴露存在与否）。

  /** 我的票列表：影片、场次时间、厅、座位、取票码、状态、能不能退 */
  app.get("/api/personal/cinema/tickets", async (_request, reply) => {
    const client = await requireClient(reply);
    if (!client) return;
    const result = await listMyTicketOrders(options.db, {
      clientId: client.id,
      now: options.now?.() ?? new Date(),
    });
    if (result.status !== 200) {
      reply.code(result.status).send(result.body);
      return;
    }
    reply.send(result.body);
  });

  /** 单张票详情；别人的票 → 404 */
  app.get<{ Params: { id: string } }>(
    "/api/personal/cinema/tickets/:id",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
      },
    },
    async (request, reply) => {
      const client = await requireClient(reply);
      if (!client) return;
      const result = await getMyTicketOrder(options.db, {
        orderId: request.params.id,
        clientId: client.id,
        now: options.now?.() ?? new Date(),
      });
      if (result.status !== 200) {
        reply.code(result.status).send(result.body);
        return;
      }
      reply.send(result.body);
    },
  );

  /**
   * C25c：申请退票。
   *
   * **不直接退** —— 只是发起：服务器写入 pending_action + 真人确认令牌，
   * 顾客还要去确认页点一下才生效（复用 C19f 的既有行为与规则，未改任何手续费/截止时间逻辑）。
   */
  app.post<{ Params: { id: string } }>(
    "/api/personal/cinema/tickets/:id/refund",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
      },
    },
    async (request, reply) => {
      const client = await requireClient(reply);
      if (!client) return;
      const result = await requestRefundForCustomer(options.db, {
        orderId: request.params.id,
        clientId: client.id,
        webBaseUrl: options.webBaseUrl ?? "http://localhost:3000",
        now: options.now?.() ?? new Date(),
      });
      reply.code(result.status).send(result.body);
    },
  );
}
