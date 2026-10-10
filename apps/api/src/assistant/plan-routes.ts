/**
 * 方案存取与发起/补救路由（C21c / C21h）。
 * C21h：POST /plans 只存草稿方案页，不向商家发写请求；订位/锁座走 POST /plans/:id/book。
 * 边界：本文件可读写 assistant_plans；调商家一律经 HTTP（book-flow / http-client）。
 */

import { randomUUID } from "node:crypto";
import path from "node:path";

import { assistantPlans, type Db } from "@agent-code/db";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { resolveExternalClient } from "../external-auth";
import {
  initiatePlanBooking,
  merchantsNeedingPhone,
  refreshPlanStatuses,
  usablePhone,
} from "./book-flow";
import type { DatePlanOption } from "./plan-flow";
import { buildDatePlans } from "./plan-flow";
import type { DateRequirements } from "./requirements";
import { readAssistantToken } from "./token";
import { loadTimelineForClient } from "./timeline";
import { buildAssistantHttpClient } from "./tools";
import type { TokenReadResult } from "./routes";

export type PlanRoutesOptions = {
  db: Db;
  apiBaseUrl: string;
  webBaseUrl: string;
  repoRoot?: string;
  fetchImpl?: typeof fetch;
  clientTokenOverride?: string | null;
  now?: () => Date;
  /** 默认 /api/assistant；个人 Agent 传 /api/personal */
  routePrefix?: string;
  /** 方案页公开地址前缀。默认 {webBaseUrl}/assistant/plan */
  planPublicBase?: string;
  readToken?: () => TokenReadResult;
  missingTokenMessage?: string;
  /** 查到影票状态后的钩子（个人 Agent 用来把已退款记回钱包） */
  onTicketObserved?: (input: {
    clientId: string;
    ticketOrderId: string;
    cinemaAgentId: string | null;
    status: {
      ticket_status: string | null;
      payment_status: string | null;
      refund_cents: number | null;
      ticket_total_cents: number | null;
    };
  }) => Promise<void>;
};

/** note 列有时存的是联系人 JSON（草稿阶段），不能原样给用户看 */
function readableNote(note: string | null): string | null {
  if (!note) return null;
  return note.trim().startsWith("{") ? null : note;
}

function resolveRepoRoot(explicit?: string): string {
  if (explicit) return explicit;
  return path.resolve(process.cwd(), "../..");
}

function resolveToken(options: PlanRoutesOptions): string | null {
  if (options.clientTokenOverride) return options.clientTokenOverride;
  if (options.readToken) return options.readToken().token;
  return readAssistantToken({
    repoRoot: resolveRepoRoot(options.repoRoot),
    env: process.env,
  }).token;
}

export function registerAssistantPlanRoutes(
  app: FastifyInstance,
  options: PlanRoutesOptions,
): void {
  const { db } = options;
  const now = options.now ?? (() => new Date());
  const prefix = options.routePrefix ?? "/api/assistant";
  const planPublicBase = (
    options.planPublicBase ??
    `${options.webBaseUrl.replace(/\/$/, "")}/assistant/plan`
  ).replace(/\/$/, "");
  const missingTokenMessage =
    options.missingTokenMessage ?? "请先运行 pnpm assistant:init";

  app.post<{
    Body: {
      option: DatePlanOption;
      requirements: DateRequirements;
      options?: DatePlanOption[];
      selected_index?: number;
      contact_name: string;
      contact_phone: string;
      trace_id?: string | null;
    };
  }>(
    `${prefix}/plans`,
    {
      schema: {
        body: {
          type: "object",
          required: ["option", "requirements", "contact_name"],
          additionalProperties: true,
          properties: {
            option: { type: "object" },
            requirements: { type: "object" },
            options: { type: "array" },
            selected_index: { type: "integer" },
            contact_name: { type: "string", minLength: 1, maxLength: 40 },
            // 手机可选；订位时若仍空则用占位号走商家接口
            contact_phone: { type: "string", minLength: 0, maxLength: 20 },
            // 前端首轮选方案时可能仍发 null（尚未拿到 chat 的 trace）
            trace_id: { type: ["string", "null"] },
          },
        },
      },
    },
    async (request, reply) => {
      const token = resolveToken(options);
      if (!token) {
        reply.code(503).send({
          error: "assistant_token_missing",
          message: missingTokenMessage,
        });
        return;
      }

      // 拒绝任何试图直接写成已确认的请求体字段
      const smuggled = request.body as Record<string, unknown>;
      if (smuggled.status === "arranged" || smuggled.status === "confirmed") {
        reply.code(400).send({ error: "cannot_set_confirmed_status" });
        return;
      }

      const auth = await resolveExternalClient(db, `Bearer ${token}`);
      if (!auth.ok) {
        reply.code(401).send({ error: "unauthorized" });
        return;
      }

      const rawTrace =
        typeof request.body.trace_id === "string" ? request.body.trace_id.trim() : "";
      const traceId = rawTrace || randomUUID();
      const option = request.body.option as DatePlanOption;

      // C21h：生成方案页不算订位——此处不调商家写类技能
      const [plan] = await db
        .insert(assistantPlans)
        .values({
          traceId,
          clientId: auth.client.id,
          requirements: request.body.requirements,
          options: request.body.options ?? [option],
          selectedIndex: request.body.selected_index ?? 0,
          selectedOption: option,
          reservationId: null,
          reservationConfirmUrl: null,
          ticketOrderId: null,
          ticketConfirmUrl: null,
          status: "draft",
          note: JSON.stringify({
            contact_name: request.body.contact_name,
            contact_phone: request.body.contact_phone ?? "",
          }),
          createdAt: now(),
          updatedAt: now(),
        })
        .returning();

      reply.code(201).send({
        id: plan!.id,
        status: plan!.status,
        trace_id: plan!.traceId,
        reservation_confirm_url: null,
        ticket_confirm_url: null,
        steps: [],
        plan_url: `${planPublicBase}/${plan!.id}`,
        message: "方案页已生成；请在方案页点「发起订位」后再去店家确认页确认",
      });
    },
  );

  /** C21h：在方案页发起订位/锁座（写类请求只在这里） */
  app.post<{
    Params: { id: string };
    Body: { contact_name?: string; contact_phone?: string };
  }>(
    `${prefix}/plans/:id/book`,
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
            contact_name: { type: "string", minLength: 1, maxLength: 40 },
            contact_phone: { type: "string", minLength: 0, maxLength: 20 },
          },
        },
      },
    },
    async (request, reply) => {
      const token = resolveToken(options);
      if (!token) {
        reply.code(503).send({ error: "assistant_token_missing" });
        return;
      }
      const auth = await resolveExternalClient(db, `Bearer ${token}`);
      if (!auth.ok) {
        reply.code(401).send({ error: "unauthorized" });
        return;
      }

      const [plan] = await db
        .select()
        .from(assistantPlans)
        .where(eq(assistantPlans.id, request.params.id))
        .limit(1);
      if (!plan || plan.clientId !== auth.client.id) {
        reply.code(404).send({ error: "plan_not_found" });
        return;
      }

      // 已发起过则原样返回，不重复写商家
      if (plan.status !== "draft" && (plan.reservationId || plan.ticketOrderId)) {
        reply.send({
          id: plan.id,
          status: plan.status,
          reservation_confirm_url: plan.reservationConfirmUrl,
          ticket_confirm_url: plan.ticketConfirmUrl,
          steps: [],
          already_booked: true,
        });
        return;
      }

      const option = plan.selectedOption as DatePlanOption;
      let contactName = request.body?.contact_name;
      let contactPhone = request.body?.contact_phone;
      if ((!contactName || contactPhone == null || contactPhone === "") && plan.note) {
        try {
          const parsed = JSON.parse(plan.note) as {
            contact_name?: string;
            contact_phone?: string;
          };
          contactName = contactName || parsed.contact_name;
          if (contactPhone == null || contactPhone === "") {
            contactPhone = parsed.contact_phone ?? "";
          }
        } catch {
          // ignore
        }
      }
      if (!contactName) {
        reply.code(400).send({
          error: "contact_required",
          message: "需要称呼才能订位",
        });
        return;
      }
      const phoneForMerchant = usablePhone(contactPhone) ?? "";

      const client = buildAssistantHttpClient({
        apiBaseUrl: options.apiBaseUrl,
        clientToken: token,
        traceId: plan.traceId,
        fetchImpl: options.fetchImpl,
      });

      // 没填手机：先看商家公开说明是否要求手机号；要求就请用户在方案页补填，绝不发占位号
      if (!phoneForMerchant) {
        const needing = await merchantsNeedingPhone(client, option);
        if (needing.length > 0) {
          reply.code(400).send({
            error: "phone_required",
            merchants: needing,
            message: `${needing.join("、")}需要留手机号才能确认，请在下面填一下（只用于这次，不会自动存进资料）`,
          });
          return;
        }
      }

      const book = await initiatePlanBooking({
        client,
        option,
        contact: {
          contact_name: contactName,
          contact_phone: phoneForMerchant,
        },
        fetchImpl: options.fetchImpl,
        apiBaseUrl: options.apiBaseUrl,
      });

      if (!book.ok) {
        reply.code(409).send({
          error: book.error ?? "booking_failed",
          steps: book.steps,
          message: "发起失败，已尝试作废另一项；请换一套方案或稍后再试",
        });
        return;
      }

      const [updated] = await db
        .update(assistantPlans)
        .set({
          reservationId: book.reservation_id,
          reservationConfirmUrl: book.reservation_confirm_url,
          ticketOrderId: book.ticket_order_id,
          ticketConfirmUrl: book.ticket_confirm_url,
          status: "pending_confirm",
          updatedAt: now(),
        })
        .where(eq(assistantPlans.id, plan.id))
        .returning();

      reply.send({
        id: updated!.id,
        status: updated!.status,
        reservation_confirm_url: updated!.reservationConfirmUrl,
        ticket_confirm_url: updated!.ticketConfirmUrl,
        steps: book.steps,
        already_booked: false,
      });
    },
  );

  app.get<{ Params: { id: string } }>(
    `${prefix}/plans/:id`,
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          additionalProperties: false,
          properties: { id: { type: "string", format: "uuid" } },
        },
      },
    },
    async (request, reply) => {
      const token = resolveToken(options);
      if (!token) {
        reply.code(503).send({ error: "assistant_token_missing" });
        return;
      }
      const auth = await resolveExternalClient(db, `Bearer ${token}`);
      if (!auth.ok) {
        reply.code(401).send({ error: "unauthorized" });
        return;
      }

      const [plan] = await db
        .select()
        .from(assistantPlans)
        .where(eq(assistantPlans.id, request.params.id))
        .limit(1);
      if (!plan || plan.clientId !== auth.client.id) {
        reply.code(404).send({ error: "plan_not_found" });
        return;
      }

      const selected = plan.selectedOption as DatePlanOption | null;
      const client = buildAssistantHttpClient({
        apiBaseUrl: options.apiBaseUrl,
        clientToken: token,
        traceId: plan.traceId,
        fetchImpl: options.fetchImpl,
      });

      let reservation_status: string | null = null;
      let ticket_status: string | null = null;
      let pickup_code: string | null = null;
      let payment_status: string | null = null;
      let refreshedRefundCents: number | null = null;

      if (selected) {
        const refreshed = await refreshPlanStatuses({
          client,
          restaurantAgentId: selected.restaurant_agent_id,
          cinemaAgentId: selected.cinema_agent_id,
          reservationId: plan.reservationId,
          ticketOrderId: plan.ticketOrderId,
        });
        reservation_status = refreshed.reservation_status;
        ticket_status = refreshed.ticket_status;
        pickup_code = refreshed.pickup_code;
        payment_status = refreshed.payment_status;
        refreshedRefundCents = refreshed.refund_cents;
        if (plan.ticketOrderId && options.onTicketObserved) {
          await options.onTicketObserved({
            clientId: auth.client.id,
            ticketOrderId: plan.ticketOrderId,
            cinemaAgentId: selected.cinema_agent_id ?? null,
            status: refreshed,
          });
        }
      }

      let status = plan.status;
      let partialNote: string | null = null;
      const activities = (selected as DatePlanOption | null)?.activities ?? "both";
      const fullyArranged =
        activities === "eat_only"
          ? reservation_status === "confirmed"
          : activities === "watch_only"
            ? ticket_status === "issued"
            : reservation_status === "confirmed" && ticket_status === "issued";
      if (fullyArranged && status !== "arranged") {
        status = "arranged";
        await db
          .update(assistantPlans)
          .set({ status: "arranged", updatedAt: now(), note: null })
          .where(eq(assistantPlans.id, plan.id));
      } else if (
        activities === "both" &&
        // 已安排好之后又退了票 / 取消了订位，也要按此刻的真实状态改过来
        (status === "pending_confirm" || status === "arranged") &&
        ((reservation_status &&
          ["cancelled", "expired"].includes(reservation_status) &&
          ticket_status === "issued") ||
          (ticket_status &&
            ["cancelled", "expired", "refunded"].includes(ticket_status) &&
            reservation_status === "confirmed") ||
          (reservation_status &&
            ["cancelled", "expired"].includes(reservation_status) &&
            ticket_status &&
            ["cancelled", "expired", "refunded"].includes(ticket_status) === false &&
            ticket_status === "pending_confirm") ||
          (ticket_status &&
            ["cancelled", "expired", "refunded"].includes(ticket_status) &&
            reservation_status === "pending_confirm"))
      ) {
        // 一项成、一项黄；或一项黄一项仍待确认
        const oneOk =
          reservation_status === "confirmed" || ticket_status === "issued";
        const oneBad =
          (reservation_status != null &&
            ["cancelled", "expired"].includes(reservation_status)) ||
          (ticket_status != null &&
            ["cancelled", "expired", "refunded"].includes(ticket_status));
        if (oneOk && oneBad) {
          status = "partial_failed";
          partialNote =
            reservation_status === "confirmed"
              ? ticket_status === "refunded"
                ? "电影票已退，餐厅订位还在"
                : "电影票未确认或已取消，餐厅订位还在"
              : "订位未确认或已取消，电影票还在";
          await db
            .update(assistantPlans)
            .set({ status: "partial_failed", updatedAt: now(), note: partialNote })
            .where(eq(assistantPlans.id, plan.id));
        }
      }

      if (status === "partial_failed" && !partialNote) {
        // 按此刻的真实状态描述，不复读旧备注
        if (reservation_status === "confirmed" && ticket_status === "refunded") {
          partialNote = "电影票已退，餐厅订位还在";
        } else if (reservation_status === "confirmed") {
          partialNote = "电影票未确认或已取消，餐厅订位还在";
        } else if (ticket_status === "issued") {
          partialNote = "订位未确认或已取消，电影票还在";
        }
      }

      reply.send({
        id: plan.id,
        status,
        trace_id: plan.traceId,
        requirements: plan.requirements,
        selected_option: plan.selectedOption,
        reservation_id: plan.reservationId,
        reservation_confirm_url: plan.reservationConfirmUrl,
        reservation_status,
        ticket_order_id: plan.ticketOrderId,
        ticket_confirm_url: plan.ticketConfirmUrl,
        ticket_status,
        payment_status,
        refund_cents: refreshedRefundCents,
        pickup_code,
        note: partialNote ?? readableNote(plan.note),
        arranged: status === "arranged",
        message:
          status === "arranged"
            ? ticket_status === "refunded"
              ? reservation_status === "confirmed"
                ? "电影票已退，餐厅订位还在"
                : "电影票已退"
              : // 个人 Agent 里电影票要用虚拟币付：出了票还没付，就不能说「安排好了」
                options.onTicketObserved &&
              activities !== "eat_only" &&
              ticket_status === "issued" &&
              payment_status !== "paid_virtual"
              ? "已出票，待付款（虚拟币）"
              : "约会安排好了"
            : status === "partial_failed"
              ? partialNote ?? readableNote(plan.note) ?? "有一项未完成"
              : null,
      });
    },
  );

  app.get<{ Params: { id: string } }>(
    `${prefix}/plans/:id/timeline`,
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
      const token = resolveToken(options);
      if (!token) {
        reply.code(503).send({ error: "assistant_token_missing" });
        return;
      }
      const auth = await resolveExternalClient(db, `Bearer ${token}`);
      if (!auth.ok) {
        reply.code(401).send({ error: "unauthorized" });
        return;
      }
      const [plan] = await db
        .select()
        .from(assistantPlans)
        .where(eq(assistantPlans.id, request.params.id))
        .limit(1);
      if (!plan || plan.clientId !== auth.client.id) {
        reply.code(404).send({ error: "plan_not_found" });
        return;
      }

      const entries = await loadTimelineForClient(db, {
        traceId: plan.traceId,
        clientId: auth.client.id,
      });
      reply.send({ trace_id: plan.traceId, entries });
    },
  );

  /** 重新安排失败的那一项 */
  app.post<{ Params: { id: string }; Body: { contact_name: string; contact_phone: string } }>(
    `${prefix}/plans/:id/rearrange`,
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object",
          required: ["contact_name", "contact_phone"],
          properties: {
            contact_name: { type: "string", minLength: 1, maxLength: 40 },
            contact_phone: { type: "string", minLength: 5, maxLength: 20 },
          },
        },
      },
    },
    async (request, reply) => {
      const token = resolveToken(options);
      if (!token) {
        reply.code(503).send({ error: "assistant_token_missing" });
        return;
      }
      const auth = await resolveExternalClient(db, `Bearer ${token}`);
      if (!auth.ok) {
        reply.code(401).send({ error: "unauthorized" });
        return;
      }
      const [plan] = await db
        .select()
        .from(assistantPlans)
        .where(eq(assistantPlans.id, request.params.id))
        .limit(1);
      if (!plan || plan.clientId !== auth.client.id) {
        reply.code(404).send({ error: "plan_not_found" });
        return;
      }

      const selected = plan.selectedOption as DatePlanOption;
      const requirements = plan.requirements as DateRequirements;
      const client = buildAssistantHttpClient({
        apiBaseUrl: options.apiBaseUrl,
        clientToken: token,
        traceId: plan.traceId,
        fetchImpl: options.fetchImpl,
      });

      const refreshed = await refreshPlanStatuses({
        client,
        restaurantAgentId: selected.restaurant_agent_id,
        cinemaAgentId: selected.cinema_agent_id,
        reservationId: plan.reservationId,
        ticketOrderId: plan.ticketOrderId,
      });

      const needTicket =
        refreshed.ticket_status !== "issued" &&
        refreshed.ticket_status !== "pending_confirm";
      const needReservation =
        refreshed.reservation_status !== "confirmed" &&
        refreshed.reservation_status !== "pending_confirm";

      // 按原条件找替代，只重发失败项
      const plans = await buildDatePlans({
        client,
        requirements,
        now: now(),
        maxOptions: 5,
      });
      const alt =
        plans.options.find((opt) => {
          if (needTicket && refreshed.reservation_status === "confirmed") {
            // 新场次须与已确认订位衔接
            return opt.dinner_start === selected.dinner_start
              ? false
              : opt.restaurant_merchant_id === selected.restaurant_merchant_id ||
                  true;
          }
          return opt.id !== selected.id;
        }) ?? plans.options[0];

      if (!alt) {
        reply.code(409).send({ error: "no_alternative", message: "找不到替代方案" });
        return;
      }

      if (needTicket && alt.cinema_agent_id && alt.showtime_id) {
        const hold = await client.callSkill(alt.cinema_agent_id, "hold_seats", {
          showtime_id: alt.showtime_id,
          seats: alt.seat_labels,
          contact_name: request.body.contact_name,
          contact_phone: request.body.contact_phone,
        });
        if (hold.status < 200 || hold.status >= 300) {
          reply.code(409).send({ error: "hold_seats_failed", body: hold.body });
          return;
        }
        const holdBody = hold.body as { order_id: string; confirm_url: string };
        await db
          .update(assistantPlans)
          .set({
            ticketOrderId: holdBody.order_id,
            ticketConfirmUrl: holdBody.confirm_url,
            selectedOption: { ...selected, ...alt, dinner_start: selected.dinner_start },
            status: "pending_confirm",
            note: null,
            updatedAt: now(),
          })
          .where(eq(assistantPlans.id, plan.id));
      }

      if (needReservation && alt.restaurant_agent_id && alt.dinner_start) {
        const reserve = await client.callSkill(
          alt.restaurant_agent_id,
          "create_reservation_request",
          {
            party_size: requirements.party_size,
            reserved_for: alt.dinner_start,
            contact_name: request.body.contact_name,
            contact_phone: request.body.contact_phone,
          },
        );
        if (reserve.status < 200 || reserve.status >= 300) {
          reply.code(409).send({ error: "reservation_failed", body: reserve.body });
          return;
        }
        const body = reserve.body as { reservation_id: string; confirm_url: string };
        await db
          .update(assistantPlans)
          .set({
            reservationId: body.reservation_id,
            reservationConfirmUrl: body.confirm_url,
            selectedOption: alt,
            status: "pending_confirm",
            note: null,
            updatedAt: now(),
          })
          .where(eq(assistantPlans.id, plan.id));
      }

      reply.send({ ok: true, id: plan.id });
    },
  );

  /** 对已出票订单发起退票（公开 request_refund）；真人仍须在影院确认页点一次 */
  app.post<{ Params: { id: string } }>(
    `${prefix}/plans/:id/refund`,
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
      const token = resolveToken(options);
      if (!token) {
        reply.code(503).send({ error: "assistant_token_missing" });
        return;
      }
      const auth = await resolveExternalClient(db, `Bearer ${token}`);
      if (!auth.ok) {
        reply.code(401).send({ error: "unauthorized" });
        return;
      }
      const [plan] = await db
        .select()
        .from(assistantPlans)
        .where(eq(assistantPlans.id, request.params.id))
        .limit(1);
      if (!plan || plan.clientId !== auth.client.id) {
        reply.code(404).send({ error: "plan_not_found" });
        return;
      }
      if (!plan.ticketOrderId) {
        reply.code(409).send({ error: "no_ticket", message: "这份方案没有影票订单" });
        return;
      }
      const selected = plan.selectedOption as DatePlanOption;
      if (!selected?.cinema_agent_id) {
        reply.code(409).send({ error: "no_cinema", message: "找不到影院 Agent" });
        return;
      }
      const client = buildAssistantHttpClient({
        apiBaseUrl: options.apiBaseUrl,
        clientToken: token,
        traceId: plan.traceId,
        fetchImpl: options.fetchImpl,
      });
      const refreshed = await refreshPlanStatuses({
        client,
        restaurantAgentId: selected.restaurant_agent_id,
        cinemaAgentId: selected.cinema_agent_id,
        reservationId: plan.reservationId,
        ticketOrderId: plan.ticketOrderId,
      });
      if (refreshed.ticket_status === "refunded") {
        reply.send({
          ok: true,
          already_refunded: true,
          ticket_status: "refunded",
          message: "已经退过了",
        });
        return;
      }
      if (refreshed.ticket_status !== "issued") {
        reply.code(409).send({
          error: "not_issued",
          ticket_status: refreshed.ticket_status,
          message: "只有已出票的订单才能退票；未确认的请在确认页点「不订了」",
        });
        return;
      }
      const refund = await client.callSkill(selected.cinema_agent_id, "request_refund", {
        order_id: plan.ticketOrderId,
      });
      if (refund.status < 200 || refund.status >= 300) {
        reply.code(409).send({
          error: "refund_failed",
          body: refund.body,
          message: "发起退票失败",
        });
        return;
      }
      const confirmUrl = String(
        (refund.body as { confirm_url?: string }).confirm_url ?? "",
      );
      reply.send({
        ok: true,
        ticket_refund_url: confirmUrl || null,
        message: "已发起退票；请在影院确认页再点一次确认",
      });
    },
  );

  /** 全部取消：已确认项走 request_refund / request_reservation_cancel（仍需真人点确认） */
  app.post<{ Params: { id: string } }>(
    `${prefix}/plans/:id/cancel-all`,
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
      const token = resolveToken(options);
      if (!token) {
        reply.code(503).send({ error: "assistant_token_missing" });
        return;
      }
      const auth = await resolveExternalClient(db, `Bearer ${token}`);
      if (!auth.ok) {
        reply.code(401).send({ error: "unauthorized" });
        return;
      }
      const [plan] = await db
        .select()
        .from(assistantPlans)
        .where(eq(assistantPlans.id, request.params.id))
        .limit(1);
      if (!plan || plan.clientId !== auth.client.id) {
        reply.code(404).send({ error: "plan_not_found" });
        return;
      }

      const selected = plan.selectedOption as DatePlanOption;
      const client = buildAssistantHttpClient({
        apiBaseUrl: options.apiBaseUrl,
        clientToken: token,
        traceId: plan.traceId,
        fetchImpl: options.fetchImpl,
      });

      const links: { reservation_cancel_url?: string; ticket_refund_url?: string } = {};
      const refreshed = await refreshPlanStatuses({
        client,
        restaurantAgentId: selected.restaurant_agent_id,
        cinemaAgentId: selected.cinema_agent_id,
        reservationId: plan.reservationId,
        ticketOrderId: plan.ticketOrderId,
      });

      if (
        refreshed.reservation_status === "confirmed" &&
        plan.reservationId &&
        selected.restaurant_agent_id
      ) {
        const cancel = await client.callSkill(
          selected.restaurant_agent_id,
          "request_reservation_cancel",
          { reservation_id: plan.reservationId },
        );
        if (cancel.status === 200) {
          links.reservation_cancel_url = String(
            (cancel.body as { confirm_url?: string }).confirm_url ?? "",
          );
        }
      } else if (
        refreshed.reservation_status === "pending_confirm" &&
        plan.reservationConfirmUrl
      ) {
        // 待确认：走确认链接 cancel
        const tokenMatch = plan.reservationConfirmUrl.match(/\/r\/([^/?#]+)/);
        if (tokenMatch && options.fetchImpl) {
          await options.fetchImpl(
            `${options.apiBaseUrl}/api/reservations/confirm/${tokenMatch[1]}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "cancel" }),
            },
          );
        }
      }

      if (
        refreshed.ticket_status === "issued" &&
        plan.ticketOrderId &&
        selected.cinema_agent_id
      ) {
        const refund = await client.callSkill(selected.cinema_agent_id, "request_refund", {
          order_id: plan.ticketOrderId,
        });
        if (refund.status === 200) {
          links.ticket_refund_url = String(
            (refund.body as { confirm_url?: string }).confirm_url ?? "",
          );
        }
      } else if (refreshed.ticket_status === "pending_confirm" && plan.ticketConfirmUrl) {
        const tokenMatch = plan.ticketConfirmUrl.match(/\/t\/([^/?#]+)/);
        if (tokenMatch && options.fetchImpl) {
          await options.fetchImpl(
            `${options.apiBaseUrl}/api/tickets/confirm/${tokenMatch[1]}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "cancel" }),
            },
          );
        }
      }

      await db
        .update(assistantPlans)
        .set({ status: "cancelled", updatedAt: now(), note: "用户请求全部取消" })
        .where(eq(assistantPlans.id, plan.id));

      reply.send({
        ok: true,
        status: "cancelled",
        ...links,
        message: "已发起取消；已确认的项目请在店家确认页再点一次",
      });
    },
  );
}
