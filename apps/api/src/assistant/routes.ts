/**
 * 私人助理 HTTP 路由（C21a/C21b）。
 * 调别的 Agent 一律经 http-client；本文件可读本地凭证，不 import 商家内部模块。
 */

import path from "node:path";

import type { ChatModel } from "@agent-code/agent-core";
import type { FastifyInstance } from "fastify";

import { runAssistantChat } from "./chat";
import { runDatePlanningChat } from "./date-chat";
import { readAssistantToken } from "./token";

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
          },
        },
      },
    },
    async (request, reply) => {
      const token =
        options.clientTokenOverride ??
        readAssistantToken({ repoRoot, env: process.env }).token;

      if (!token) {
        reply.code(503).send({
          error: "assistant_token_missing",
          message: "尚未配置私人助理凭证，请先运行 pnpm assistant:init",
        });
        return;
      }

      const message = String(request.body.message ?? "").trim();
      if (!message) {
        reply.code(400).send({ error: "invalid_message" });
        return;
      }

      // C21b：约会类请求走代码排程；时间价格以代码为准
      const dated = await runDatePlanningChat({
        message,
        chatModel: options.chatModel,
        apiBaseUrl: options.apiBaseUrl,
        clientToken: token,
        fetchImpl: options.fetchImpl,
        now: now(),
      });
      if (dated.reply) {
        reply.send({
          reply: dated.reply,
          model: options.chatModel.modelName,
          trace_id: dated.traceId,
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
          })),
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
      });

      reply.send({
        reply: result.reply,
        model: result.model,
        trace_id: result.traceId,
        tool_rounds: result.toolRounds,
        options: [],
      });
    },
  );
}
