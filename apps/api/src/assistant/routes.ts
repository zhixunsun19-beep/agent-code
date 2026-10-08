/**
 * 私人助理 HTTP 路由（C21a）。
 * 调别的 Agent 一律经 http-client；本文件可读本地凭证，不 import 商家内部模块。
 */

import path from "node:path";

import type { ChatModel } from "@agent-code/agent-core";
import type { FastifyInstance } from "fastify";

import { runAssistantChat } from "./chat";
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
};

function resolveRepoRoot(explicit?: string): string {
  if (explicit) return explicit;
  // apps/api 为 cwd 时上两级是仓库根
  return path.resolve(process.cwd(), "../..");
}

export function registerAssistantRoutes(
  app: FastifyInstance,
  options: AssistantRoutesOptions,
): void {
  const repoRoot = resolveRepoRoot(options.repoRoot);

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
      });
    },
  );
}
