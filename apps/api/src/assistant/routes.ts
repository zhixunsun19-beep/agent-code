/**
 * 私人助理 HTTP 路由（C21a/C21b/C21f）。
 * 调别的 Agent 一律经 http-client；本文件可读本地凭证，不 import 商家内部模块。
 */

import { randomUUID } from "node:crypto";
import path from "node:path";

import type { ChatModel } from "@agent-code/agent-core";
import type { FastifyInstance } from "fastify";

import { runAssistantChat } from "./chat";
import { runDatePlanningChat } from "./date-chat";
import type { DateRequirements } from "./requirements";
import { readAssistantToken } from "./token";
import {
  ASSISTANT_MERCHANT_TIMEOUT_MS,
  ASSISTANT_MODEL_TIMEOUT_MS,
  ASSISTANT_TOTAL_TIMEOUT_MS,
} from "./timeouts";

export type AssistantRoutesOptions = {
  chatModel: ChatModel;
  apiBaseUrl: string;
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
};

function resolveRepoRoot(explicit?: string): string {
  if (explicit) return explicit;
  return path.resolve(process.cwd(), "../..");
}

export function registerAssistantRoutes(
  app: FastifyInstance,
  options: AssistantRoutesOptions,
): void {
  const repoRoot = resolveRepoRoot(options.repoRoot);
  const now = options.now ?? (() => new Date());

  app.get("/api/assistant/status", async () => {
    if (options.clientTokenOverride) {
      return { ok: true, token_ready: true, source: "override" };
    }
    const resolved = readAssistantToken({ repoRoot, env: process.env });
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
    "/api/assistant/chat",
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
            // 浏览器首句会发 null；coerceTypes:false 不会把 null 转成字符串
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
        const token =
          options.clientTokenOverride ??
          readAssistantToken({ repoRoot, env: process.env }).token;

        if (!token) {
          reply.code(503).send({
            error: "assistant_token_missing",
            message: "尚未配置私人助理凭证，请先运行 pnpm assistant:init",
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

        // C21b/C21f：约会类请求走代码排程；时间价格以代码为准
        const dated = await runDatePlanningChat({
          message,
          chatModel: options.chatModel,
          apiBaseUrl: options.apiBaseUrl,
          clientToken: token,
          fetchImpl: options.fetchImpl,
          now: clock,
          traceId,
          conversationId,
          previousRequirements: request.body.requirements ?? null,
          modelTimeoutMs,
          merchantTimeoutMs,
          totalTimeoutMs,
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
          reply.send({
            reply: dated.reply,
            model: options.chatModel.modelName,
            trace_id: dated.traceId,
            conversation_id: dated.conversationId,
            tool_rounds: 0,
            ask_again: dated.ask_again,
            requirements: dated.requirements,
            options: dated.options.map((opt) => ({
              id: opt.id,
              summary_lines: opt.summary_lines,
              dinner_start: opt.dinner_start,
              dinner_end: opt.dinner_end,
              show_start: opt.show_start,
              show_end: opt.show_end,
              walk_minutes: opt.walk_minutes,
              total_cents: opt.total_cents,
              menu_estimate_cents: opt.menu_estimate_cents,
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
              relaxed: opt.relaxed ?? null,
              reason_note: opt.reason_note ?? null,
            })),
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

        const contactHint =
          request.body.contact_name && request.body.contact_phone
            ? `用户称呼：${request.body.contact_name}；联系电话：${request.body.contact_phone}（订位/锁座时使用）。`
            : "用户尚未提供称呼和电话；需要订位或锁座前请提醒填写。";

        const result = await runAssistantChat({
          chatModel: options.chatModel,
          apiBaseUrl: options.apiBaseUrl,
          clientToken: token,
          message,
          history: request.body.history ?? [],
          fetchImpl: options.fetchImpl,
          systemExtra: contactHint,
          now: clock,
          modelTimeoutMs,
          merchantTimeoutMs,
          traceId,
        });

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

        reply.send({
          reply: result.reply,
          model: result.model,
          trace_id: result.traceId,
          conversation_id: conversationId ?? result.traceId,
          tool_rounds: result.toolRounds,
          options: [],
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
