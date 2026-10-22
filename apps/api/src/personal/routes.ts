/**
 * 至洵个人 Agent 的 HTTP 入口。
 * C34c 之后只保留问商场：发现 Card + 同源转发 message:send + 身份。
 */

import path from "node:path";

import { externalClients, type Db } from "@agent-code/db";
import type { ChatModel } from "@agent-code/agent-core";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { resolveExternalClient } from "../external-auth";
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
  webBaseUrl?: string;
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
  const readToken = () => readPersonalToken({ repoRoot, env: process.env });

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
}
