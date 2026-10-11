/**
 * 私人助理 HTTP 路由（C21a/C21b/C21f/C21g/C21h）。
 * 调别的 Agent 一律经 http-client；本文件可读本地凭证与助理方案表，不 import 商家内部模块。
 */

import { randomUUID } from "node:crypto";
import path from "node:path";

import type { ChatModel } from "@agent-code/agent-core";
import { assistantPlans, type Db } from "@agent-code/db";
import type { FastifyInstance } from "fastify";

import { resolveExternalClient } from "../external-auth";
import { runAssistantChat } from "./chat";
import {
  formatConfirmPlanReply,
  formatDirectPayRefusal,
  formatNoPlanYetReply,
  formatNoSuchPlanReply,
  formatRefundHelpReply,
  GUIDE_NEED_REQUIREMENTS,
  GUIDE_SELECT_CARD,
  looksLikeDirectPay,
  looksLikeMenuFollowUp,
  looksLikePlanConfirm,
  looksLikeRefundHelp,
  QUERY_ONLY_LIMIT_ONCE,
  resolveSelectedOption,
} from "./confirm-flow";
import {
  ensureConversationState,
  getConversationOptions,
  getConversationRequirements,
  getConversationState,
  hasSaidQueryOnlyLimit,
  markSaidQueryOnlyLimit,
  setConversationContact,
  setConversationDraftPlan,
  setConversationOptions,
  getConversationExclusion,
  setConversationExclusion,
} from "./conversation-state";
import {
  computeDietaryExclusion,
  hasExclusions,
  scrubExcludedText,
  type DietaryExclusion,
} from "../planner/dietary-exclusion";
import { runDatePlanningChat } from "./date-chat";
import {
  hydrateConversation,
  persistConversation,
  type StoredChatMessage,
} from "../planner/conversation-store";
import type { DatePlanOption } from "./plan-flow";
import type { DateRequirements } from "./requirements";
import { sanitizeAssistantReply } from "./reply-sanitize";
import {
  checkPlanStatusForChat,
  findLatestPlanForConversation,
  looksLikeStatusCheck,
} from "./status-flow";
import { readAssistantToken } from "./token";
import { buildAssistantHttpClient } from "./tools";
import {
  ASSISTANT_MERCHANT_TIMEOUT_MS,
  ASSISTANT_MODEL_TIMEOUT_MS,
  ASSISTANT_TOTAL_TIMEOUT_MS,
} from "./timeouts";

export type PersonalTurnAugment = {
  message?: string;
  overrides?: Partial<
    Pick<DateRequirements, "party_size" | "budget_yuan" | "no_spicy" | "vegetarian" | "no_cilantro">
  > | null;
  replyNote?: string | null;
  shortCircuitReply?: string | null;
  /** 资料里的称呼/手机（手机可空） */
  contact?: { name: string; phone: string } | null;
};

export type TokenReadResult = {
  token: string | null;
  source: "env" | "file" | "override" | null;
  hint: string | null;
};

export type AssistantRoutesOptions = {
  chatModel: ChatModel;
  apiBaseUrl: string;
  /** 用于查方案存档的订位/锁座编号（C21g）；C21h 生成草稿方案页也要 */
  db?: Db;
  webBaseUrl?: string;
  /** 仓库根目录，用于读 .local/assistant-token */
  repoRoot?: string;
  /** 测试可注入：用 app.inject 模拟对外 HTTP */
  fetchImpl?: typeof fetch;
  /** 测试可直接注入凭证，跳过文件/环境 */
  clientTokenOverride?: string | null;
  /** 可注入时钟（UTC+8 业务） */
  now?: () => Date;
  modelTimeoutMs?: number;
  merchantTimeoutMs?: number;
  totalTimeoutMs?: number;
  /**
   * 路由前缀。商场助理默认 /api/assistant；个人 Agent 复用同一套规划代码时传 /api/personal。
   */
  routePrefix?: string;
  /** 方案页公开地址前缀，不含末尾斜杠。默认 {web}/assistant/plan */
  planPublicBase?: string;
  /** 覆盖凭证读取（个人 Agent 读自己的文件） */
  readToken?: () => TokenReadResult;
  missingTokenMessage?: string;
  /** 个人 Agent：用资料补条件、记忆确认。商场助理不传。 */
  augmentTurn?: (input: {
    message: string;
    conversationId: string;
    history: Array<{ role: "user" | "assistant"; content: string }>;
  }) => Promise<PersonalTurnAugment | null>;
  /**
   * 方案回复写法：full 把方案逐条写进文字（默认）；cards 文字只写结论，细节只在卡片里出现一次。
   */
  planReplyStyle?: "full" | "cards";
  /** 个人 Agent：按钱包余额去掉付不起的方案 */
  adjustPlans?: (input: {
    options: DatePlanOption[];
    reply: string;
  }) => Promise<{ options: DatePlanOption[]; reply: string }>;
};

function resolveRepoRoot(explicit?: string): string {
  if (explicit) return explicit;
  return path.resolve(process.cwd(), "../..");
}

export function serializeOption(opt: DatePlanOption) {
  return {
    id: opt.id,
    activities: opt.activities,
    party_size: opt.party_size,
    summary_lines: opt.summary_lines,
    dinner_start: opt.dinner_start,
    dinner_end: opt.dinner_end,
    show_start: opt.show_start,
    show_end: opt.show_end,
    walk_minutes: opt.walk_minutes,
    total_cents: opt.total_cents,
    menu_summary: opt.menu_summary,
    menu_estimate_cents: opt.menu_estimate_cents,
    menu_per_capita_cents: opt.menu_per_capita_cents,
    menu_items: opt.menu_items ?? [],
    menu_highlights: opt.menu_highlights ?? [],
    menu_within_budget: opt.menu_within_budget ?? null,
    other_slots_note: opt.other_slots_note ?? null,
    ticket_unit_cents: opt.ticket_unit_cents,
    ticket_total_cents: opt.ticket_total_cents,
    within_budget: opt.within_budget,
    over_budget_cents: opt.over_budget_cents,
    restaurant_name: opt.restaurant_name,
    film_title: opt.film_title,
    restaurant_agent_id: opt.restaurant_agent_id,
    cinema_agent_id: opt.cinema_agent_id,
    showtime_id: opt.showtime_id,
    seat_labels: opt.seat_labels,
    restaurant_merchant_id: opt.restaurant_merchant_id,
    cinema_merchant_id: opt.cinema_merchant_id,
    restaurant_floor: opt.restaurant_floor,
    cinema_floor: opt.cinema_floor,
    cinema_name: opt.cinema_name,
    restaurant_address: opt.restaurant_address ?? null,
    cinema_address: opt.cinema_address ?? null,
    relaxed: opt.relaxed ?? null,
    reason_note: opt.reason_note ?? null,
  };
}

export function registerAssistantRoutes(
  app: FastifyInstance,
  options: AssistantRoutesOptions,
): void {
  const repoRoot = resolveRepoRoot(options.repoRoot);
  const now = options.now ?? (() => new Date());
  const webBaseUrl = (options.webBaseUrl ?? "http://localhost:3000").replace(/\/$/, "");
  const prefix = options.routePrefix ?? "/api/assistant";
  const planPublicBase = (
    options.planPublicBase ?? `${webBaseUrl}/assistant/plan`
  ).replace(/\/$/, "");
  const missingTokenMessage =
    options.missingTokenMessage ?? "尚未配置私人助理凭证，请先运行 pnpm assistant:init";

  function currentToken(): TokenReadResult {
    if (options.clientTokenOverride) {
      return { token: options.clientTokenOverride, source: "override", hint: null };
    }
    if (options.readToken) return options.readToken();
    return readAssistantToken({ repoRoot, env: process.env });
  }

  app.get(`${prefix}/status`, async () => {
    const resolved = currentToken();
    return {
      ok: true,
      token_ready: Boolean(resolved.token),
      source: resolved.source,
      hint: resolved.hint,
    };
  });

  app.post<{
    Body: {
      message?: string;
      history?: Array<{ role: "user" | "assistant"; content: string }>;
      contact_name?: string;
      contact_phone?: string;
      conversation_id?: string | null;
      requirements?: DateRequirements | null;
      trace_id?: string | null;
    };
  }>(
    `${prefix}/chat`,
    {
      schema: {
        body: {
          type: "object",
          required: ["message"],
          additionalProperties: false,
          properties: {
            message: { type: "string", minLength: 1, maxLength: 2000 },
            history: {
              type: "array",
              maxItems: 40,
              items: {
                type: "object",
                required: ["role", "content"],
                additionalProperties: false,
                properties: {
                  role: { type: "string", enum: ["user", "assistant"] },
                  content: { type: "string", maxLength: 8000 },
                },
              },
            },
            contact_name: { type: "string", maxLength: 40 },
            contact_phone: { type: "string", maxLength: 20 },
            conversation_id: { type: ["string", "null"], maxLength: 80 },
            trace_id: { type: ["string", "null"], maxLength: 80 },
            requirements: {
              type: ["object", "null"],
              additionalProperties: true,
            },
          },
        },
      },
    },
    async (request, reply) => {
      const rawTrace =
        typeof request.body.trace_id === "string" ? request.body.trace_id.trim() : "";
      const traceId = rawTrace || randomUUID();
      const rawConversation =
        typeof request.body.conversation_id === "string"
          ? request.body.conversation_id.trim()
          : "";
      const conversationId = rawConversation || undefined;
      const started = Date.now();

      try {
        const token = currentToken().token;

        if (!token) {
          reply.code(503).send({
            error: "assistant_token_missing",
            message: missingTokenMessage,
            trace_id: traceId,
          });
          return;
        }

        const message = String(request.body.message ?? "").trim();
        if (!message) {
          reply.code(400).send({ error: "invalid_message", trace_id: traceId });
          return;
        }

        const clock = now();
        const modelTimeoutMs = options.modelTimeoutMs ?? ASSISTANT_MODEL_TIMEOUT_MS;
        const merchantTimeoutMs =
          options.merchantTimeoutMs ?? ASSISTANT_MERCHANT_TIMEOUT_MS;
        const totalTimeoutMs = options.totalTimeoutMs ?? ASSISTANT_TOTAL_TIMEOUT_MS;

        const convId = conversationId ?? traceId;

        // 先从库里接上这段对话（服务重启 / 页面刷新后「行」「选方案 N」照样认得上一轮方案）
        let storeClientId: string | null = null;
        let storedMessages: StoredChatMessage[] = [];
        if (options.db) {
          const early = await resolveExternalClient(options.db, `Bearer ${token}`);
          if (early.ok) {
            storeClientId = early.client.id;
            try {
              storedMessages = await hydrateConversation(options.db, convId, storeClientId);
            } catch (error) {
              request.log.warn(
                { trace_id: traceId, err: error instanceof Error ? error.message : String(error) },
                "conversation_hydrate_failed",
              );
            }
          }
        }
        const rawHistory =
          request.body.history && request.body.history.length > 0
            ? request.body.history
            : storedMessages.slice(-20).map(({ role, content }) => ({ role, content }));
        // 忌口排除表：本轮所有出门的回复、给模型的历史都要过一遍（见下方）
        let exclusion: DietaryExclusion | null = getConversationExclusion(convId);
        let effectiveHistory = rawHistory;

        const send = async (payload: Record<string, unknown>) => {
          // 被忌口排除的店：名字和菜名所在句子整句删掉，不管是哪条路径生成的回复
          if (hasExclusions(exclusion) && typeof payload.reply === "string") {
            payload.reply = scrubExcludedText(payload.reply, exclusion) || "按忌口能排的就是上面这些。";
          }
          // 方案卡片只在这轮出了新方案时才发；选方案、追问等回复不重复发卡片
          if (payload.options_replaced !== true && Array.isArray(payload.options)) {
            payload.options = [];
          }
          if (options.db && storeClientId) {
            const at = new Date().toISOString();
            const replaced = payload.options_replaced === true && Array.isArray(payload.options);
            try {
              await persistConversation(options.db, convId, storeClientId, [
                { role: "user", content: message, at },
                {
                  role: "assistant",
                  content: String(payload.reply ?? ""),
                  at,
                  ...(replaced ? { options: payload.options as unknown[] } : {}),
                  ...(typeof payload.plan_url === "string" ? { plan_url: payload.plan_url } : {}),
                },
              ]);
            } catch (error) {
              request.log.warn(
                { trace_id: traceId, err: error instanceof Error ? error.message : String(error) },
                "conversation_persist_failed",
              );
            }
          }
          reply.send(payload);
        };

        ensureConversationState(convId);
        const isPersonal = (options.routePrefix ?? "").includes("personal");
        if (request.body.contact_name) {
          setConversationContact(convId, {
            name: request.body.contact_name,
            phone: request.body.contact_phone ?? "",
          });
        }

        const turn = options.augmentTurn
          ? await options.augmentTurn({
              message,
              conversationId: convId,
              history: effectiveHistory,
            })
          : null;
        // 资料 / 本轮条件里有忌口：服务端先算出整家要排除的店（含菜名），之后
        // 工具结果、历史、回复里都不让模型看到或说出这些店
        {
          const reqNow =
            getConversationRequirements(convId) ?? request.body.requirements ?? null;
          const noSpicy = Boolean(turn?.overrides?.no_spicy || reqNow?.no_spicy);
          if (noSpicy && !hasExclusions(exclusion)) {
            const exClient = buildAssistantHttpClient({
              apiBaseUrl: options.apiBaseUrl,
              clientToken: token,
              traceId,
              fetchImpl: options.fetchImpl,
              timeoutMs: merchantTimeoutMs,
            });
            exclusion = await computeDietaryExclusion(exClient, { no_spicy: true });
            setConversationExclusion(convId, exclusion);
          }
          if (hasExclusions(exclusion)) {
            const ex = exclusion;
            effectiveHistory = rawHistory
              .map((h) => ({ ...h, content: scrubExcludedText(h.content, ex) }))
              .filter((h) => h.content.trim().length > 0);
          }
        }

        if (turn?.contact?.name) {
          setConversationContact(convId, {
            name: turn.contact.name,
            phone: turn.contact.phone ?? "",
          });
        }
        if (turn?.shortCircuitReply) {
          const totalMs = Date.now() - started;
          await send({
            reply: sanitizeAssistantReply(turn.shortCircuitReply),
            model: options.chatModel.modelName,
            trace_id: traceId,
            conversation_id: convId,
            tool_rounds: 0,
            options: getConversationOptions(convId).map(serializeOption),
            options_replaced: false,
            elapsed_ms: totalMs,
            timing: {
              total_ms: totalMs,
              model_ms: 0,
              merchant_ms: 0,
              model_calls: 0,
              merchant_calls: 0,
            },
          });
          return;
        }
        const replyNote = turn?.replyNote?.trim() ? turn.replyNote.trim() : null;

        // 直接付款 / 退票：代码短路，不进模型，不扣款不退票
        if (
          options.db &&
          (looksLikeDirectPay(message) || looksLikeRefundHelp(message))
        ) {
          const auth = await resolveExternalClient(options.db, `Bearer ${token}`);
          if (!auth.ok) {
            reply.code(401).send({ error: "unauthorized", trace_id: traceId });
            return;
          }
          const plan = await findLatestPlanForConversation(options.db, {
            clientId: auth.client.id,
            conversationId: convId,
            traceId,
            fallbackToClientLatest: isPersonal,
          });
          const planUrl = plan ? `${planPublicBase}/${plan.id}` : null;
          const selected = plan?.selectedOption as DatePlanOption | null;
          let ticketStatus: string | null = null;
          let paymentStatus: string | null = null;
          let refundCents: number | null = null;
          if (plan?.ticketOrderId && selected?.cinema_agent_id) {
            const client = buildAssistantHttpClient({
              apiBaseUrl: options.apiBaseUrl,
              clientToken: token,
              traceId,
              fetchImpl: options.fetchImpl,
              timeoutMs: merchantTimeoutMs,
            });
            const status = await client.callSkill(
              selected.cinema_agent_id,
              "get_ticket_status",
              { order_id: plan.ticketOrderId },
            );
            if (status.status === 200) {
              const body = status.body as {
                status?: string;
                payment_status?: string;
                refund_cents?: number;
              };
              ticketStatus = String(body.status ?? "") || null;
              paymentStatus = body.payment_status ?? null;
              refundCents = typeof body.refund_cents === "number" ? body.refund_cents : null;
            }
          }
          // 说的是哪一套：在本对话方案里找得到就叫「方案 N」，否则用店名 + 片名
          let planLabel: string | null = null;
          if (selected) {
            const idx = getConversationOptions(convId).findIndex((o) => o.id === selected.id);
            if (idx >= 0) {
              planLabel = selected.film_title
                ? `方案 ${idx + 1}（《${selected.film_title}》）`
                : `方案 ${idx + 1}`;
            }
            else {
              const parts = [
                selected.restaurant_name,
                selected.film_title ? `《${selected.film_title}》` : null,
              ].filter(Boolean);
              if (parts.length > 0) planLabel = `「${parts.join(" + ")}」那套`;
            }
          }
          const ticketState = {
            planUrl,
            ticketStatus,
            paymentStatus,
            refundCents,
            hasTicketOrder: Boolean(plan?.ticketOrderId),
            planLabel,
          };
          const helpReply = looksLikeDirectPay(message)
            ? formatDirectPayRefusal(ticketState)
            : formatRefundHelpReply(ticketState);
          const totalMs = Date.now() - started;
          await send({
            reply: sanitizeAssistantReply(helpReply),
            model: options.chatModel.modelName,
            trace_id: traceId,
            conversation_id: convId,
            tool_rounds: 0,
            options: getConversationOptions(convId).map(serializeOption),
            options_replaced: false,
            plan_url: planUrl,
            elapsed_ms: totalMs,
            timing: {
              total_ms: totalMs,
              model_ms: 0,
              merchant_ms: 0,
              model_calls: 0,
              merchant_calls: 0,
            },
          });
          return;
        }

        // C21h：说「行/ok」→ 代码生成草稿方案页（不调模型、不调商家写类）
        if (looksLikePlanConfirm(message) && !looksLikeMenuFollowUp(message)) {
          const state = getConversationState(convId);
          const optionsList =
            state?.options?.length ? state.options : getConversationOptions(convId);
          const requirements =
            state?.requirements ??
            request.body.requirements ??
            getConversationRequirements(convId);

          if (!optionsList || optionsList.length === 0 || !requirements) {
            const totalMs = Date.now() - started;
            await send({
              reply: sanitizeAssistantReply(formatNoPlanYetReply()),
              model: options.chatModel.modelName,
              trace_id: traceId,
              conversation_id: convId,
              tool_rounds: 0,
              options: [],
              options_replaced: false,
              elapsed_ms: totalMs,
              timing: {
                total_ms: totalMs,
                model_ms: 0,
                merchant_ms: 0,
                model_calls: 0,
                merchant_calls: 0,
              },
            });
            return;
          }

          const selected = resolveSelectedOption(
            message,
            optionsList,
            state?.recommendedOptionId ?? null,
          );
          if (!selected) {
            const totalMs = Date.now() - started;
            await send({
              reply: sanitizeAssistantReply(formatNoSuchPlanReply(optionsList.length)),
              model: options.chatModel.modelName,
              trace_id: traceId,
              conversation_id: convId,
              tool_rounds: 0,
              options: optionsList.map(serializeOption),
              options_replaced: false,
              elapsed_ms: totalMs,
              timing: {
                total_ms: totalMs,
                model_ms: 0,
                merchant_ms: 0,
                model_calls: 0,
                merchant_calls: 0,
              },
            });
            return;
          }

          const picked = {
            index: Math.max(0, optionsList.findIndex((o) => o.id === selected.id)) + 1,
            option: selected,
          };

          // 同一对话同一套方案重复「行」→ 同一链接
          if (
            state?.draftPlanUrl &&
            state.draftPlanOptionId === selected.id &&
            state.draftPlanId
          ) {
            const totalMs = Date.now() - started;
            await send({
              reply: sanitizeAssistantReply(formatConfirmPlanReply(state.draftPlanUrl, picked)),
              model: options.chatModel.modelName,
              trace_id: traceId,
              conversation_id: convId,
              tool_rounds: 0,
              options: optionsList.map(serializeOption),
              options_replaced: false,
              plan_url: state.draftPlanUrl,
              elapsed_ms: totalMs,
              timing: {
                total_ms: totalMs,
                model_ms: 0,
                merchant_ms: 0,
                model_calls: 0,
                merchant_calls: 0,
              },
            });
            return;
          }

          if (!options.db) {
            reply.code(503).send({
              error: "assistant_db_missing",
              message: "无法生成方案页",
              trace_id: traceId,
            });
            return;
          }

          const auth = await resolveExternalClient(options.db, `Bearer ${token}`);
          if (!auth.ok) {
            reply.code(401).send({ error: "unauthorized", trace_id: traceId });
            return;
          }

          const contactName =
            request.body.contact_name ??
            state?.contact?.name ??
            turn?.contact?.name ??
            "访客";
          // 没有手机就空着：店家要手机时在方案页当场填，绝不塞占位号
          const contactPhone =
            (request.body.contact_phone && request.body.contact_phone.trim()) ||
            (state?.contact?.phone && state.contact.phone.trim()) ||
            (turn?.contact?.phone && turn.contact.phone.trim()) ||
            "";

          const selectedIndex = Math.max(
            0,
            optionsList.findIndex((o) => o.id === selected.id),
          );
          const [plan] = await options.db
            .insert(assistantPlans)
            .values({
              traceId,
              clientId: auth.client.id,
              requirements,
              options: optionsList,
              selectedIndex,
              selectedOption: selected,
              reservationId: null,
              reservationConfirmUrl: null,
              ticketOrderId: null,
              ticketConfirmUrl: null,
              status: "draft",
              note: JSON.stringify({
                contact_name: contactName,
                contact_phone: contactPhone,
              }),
              createdAt: clock,
              updatedAt: clock,
            })
            .returning();

          const planUrl = `${planPublicBase}/${plan!.id}`;
          setConversationDraftPlan(convId, {
            planId: plan!.id,
            planUrl,
            optionId: selected.id,
          });

          const totalMs = Date.now() - started;
          await send({
            reply: sanitizeAssistantReply(formatConfirmPlanReply(planUrl, picked)),
            model: options.chatModel.modelName,
            trace_id: traceId,
            conversation_id: convId,
            tool_rounds: 0,
            options: optionsList.map(serializeOption),
            options_replaced: false,
            plan_url: planUrl,
            elapsed_ms: totalMs,
            timing: {
              total_ms: totalMs,
              model_ms: 0,
              merchant_ms: 0,
              model_calls: 0,
              merchant_calls: 0,
            },
          });
          return;
        }

        // C21g：查状态走方案里存的编号，不要求用户报单号，不新建订位
        if (looksLikeStatusCheck(message) && options.db) {
          const auth = await resolveExternalClient(options.db, `Bearer ${token}`);
          if (!auth.ok) {
            reply.code(401).send({ error: "unauthorized", trace_id: traceId });
            return;
          }
          const client = buildAssistantHttpClient({
            apiBaseUrl: options.apiBaseUrl,
            clientToken: token,
            traceId,
            fetchImpl: options.fetchImpl,
            timeoutMs: merchantTimeoutMs,
          });
          const statusResult = await checkPlanStatusForChat({
            db: options.db,
            client,
            clientId: auth.client.id,
            conversationId: convId,
            traceId,
            planPublicBase,
            fallbackToClientLatest: isPersonal,
          });
          const totalMs = Date.now() - started;
          const m = client.metrics;
          await send({
            reply: sanitizeAssistantReply(statusResult.reply),
            model: options.chatModel.modelName,
            trace_id: traceId,
            conversation_id: convId,
            tool_rounds: 0,
            options: getConversationOptions(convId).map(serializeOption),
            options_replaced: false,
            elapsed_ms: totalMs,
            timing: {
              total_ms: totalMs,
              model_ms: 0,
              merchant_ms: m.merchantMs,
              model_calls: 0,
              merchant_calls: m.merchantCallCount,
            },
            status_check: {
              found: statusResult.found,
              skills: statusResult.skillCalls,
            },
          });
          return;
        }

        // C21b/C21f：约会类请求走代码排程；时间价格以代码为准
        const dated = await runDatePlanningChat({
          message,
          chatModel: options.chatModel,
          apiBaseUrl: options.apiBaseUrl,
          clientToken: token,
          fetchImpl: options.fetchImpl,
          now: clock,
          traceId,
          conversationId: convId,
          previousRequirements: request.body.requirements ?? null,
          modelTimeoutMs,
          merchantTimeoutMs,
          totalTimeoutMs,
          requirementOverrides: turn?.overrides ?? null,
          replyStyle: options.planReplyStyle ?? "full",
          exclusion,
        });


        if (dated.handled) {
          const totalMs = Date.now() - started;
          request.log.info(
            {
              trace_id: dated.traceId,
              total_ms: totalMs,
              model_ms: dated.metrics.modelMs,
              merchant_ms: dated.metrics.merchantMs,
              model_calls: dated.metrics.modelCalls,
              merchant_calls: dated.metrics.merchantCalls,
            },
            "assistant_chat_timing",
          );
          // 资料忌口说明放在结论靠前，不要吊在末尾
          const notedReply = replyNote ? `${replyNote}\n\n${dated.reply}` : dated.reply;
          let visibleOptions = dated.options;
          let visibleReply = notedReply;
          if (options.adjustPlans) {
            const adjusted = await options.adjustPlans({
              options: dated.options,
              reply: notedReply,
            });
            visibleOptions = adjusted.options;
            visibleReply = adjusted.reply;
            if (visibleOptions.length !== dated.options.length) {
              setConversationOptions(convId, visibleOptions, visibleOptions[0]?.id ?? null);
            }
          }
          await send({
            reply: visibleReply,
            model: options.chatModel.modelName,
            trace_id: dated.traceId,
            conversation_id: dated.conversationId,
            tool_rounds: 0,
            ask_again: dated.ask_again,
            requirements: dated.requirements,
            options: visibleOptions.map(serializeOption),
            options_replaced: visibleOptions.length > 0 && dated.options_replaced,
            elapsed_ms: totalMs,
            timing: {
              total_ms: totalMs,
              model_ms: dated.metrics.modelMs,
              merchant_ms: dated.metrics.merchantMs,
              model_calls: dated.metrics.modelCalls,
              merchant_calls: dated.metrics.merchantCalls,
            },
          });
          return;
        }

        const hasOptions = getConversationOptions(convId).length > 0;
        const alreadySaidLimit = hasSaidQueryOnlyLimit(convId);
        let contactHint = hasOptions
          ? `用户要订位时：${GUIDE_SELECT_CARD}不要说「去方案页点订位」这种在没选方案时会迷路的话。`
          : `当前还没有方案。用户要订位时：${GUIDE_NEED_REQUIREMENTS}不要引导去不存在的方案页。`;
        {
          const stateContact = getConversationState(convId)?.contact;
          const name =
            request.body.contact_name ?? turn?.contact?.name ?? stateContact?.name;
          const phone =
            request.body.contact_phone ?? turn?.contact?.phone ?? stateContact?.phone;
          if (name) {
            contactHint = `用户称呼：${name}${phone ? `；联系电话：${phone}` : "（手机可空）"}。${contactHint}`;
          } else {
            contactHint = `用户尚未提供称呼。${contactHint}`;
          }
        }
        contactHint +=
          " 聊天里只能查询，不能订位或锁座。不要输出 Markdown 表格。";
        if (!alreadySaidLimit) {
          contactHint += ` 若需说明权限，可说一次：${QUERY_ONLY_LIMIT_ONCE}`;
        } else {
          contactHint += " 不要再重复「我只能查、不能替你订」这类说明。";
        }

        const result = await runAssistantChat({
          chatModel: options.chatModel,
          apiBaseUrl: options.apiBaseUrl,
          clientToken: token,
          message,
          history: effectiveHistory,
          fetchImpl: options.fetchImpl,
          systemExtra: contactHint,
          now: clock,
          modelTimeoutMs,
          merchantTimeoutMs,
          traceId,
          exclusion,
        });

        if (
          !alreadySaidLimit &&
          /只能查|不能替你订|不能订/.test(result.reply)
        ) {
          markSaidQueryOnlyLimit(convId);
        }

        const totalMs = Date.now() - started;
        request.log.info(
          {
            trace_id: result.traceId,
            total_ms: totalMs,
            model_ms: null,
            merchant_ms: result.merchantMs,
            model_calls: result.modelCalls,
            merchant_calls: result.merchantCalls,
          },
          "assistant_chat_timing",
        );

        await send({
          reply: sanitizeAssistantReply(result.reply),
          model: result.model,
          trace_id: result.traceId,
          conversation_id: convId,
          tool_rounds: result.toolRounds,
          blocked_skills: result.blockedSkills,
          options: getConversationOptions(convId).map(serializeOption),
          options_replaced: false,
          elapsed_ms: totalMs,
          timing: {
            total_ms: totalMs,
            model_ms: null,
            merchant_ms: result.merchantMs,
            model_calls: result.modelCalls,
            merchant_calls: result.merchantCalls,
          },
        });
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : String(error);
        request.log.error(
          { trace_id: traceId, err: errMsg },
          "assistant_chat_failed",
        );
        reply.code(503).send({
          error: "assistant_busy",
          message: "刚才去问商家时卡住了，我再帮你试一次就好",
          trace_id: traceId,
        });
      }
    },
  );
}
