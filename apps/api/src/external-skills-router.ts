import type { ChatModel } from "@agent-code/agent-core";
import type { Db } from "@agent-code/db";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import type { FastifyInstance } from "fastify";

import type { AgentActivityTracker } from "./agent-activity";
import { resolveExternalClient, touchExternalClient } from "./external-auth";
import { logExternalCall } from "./external-call-log";
import { createRateLimiter, type RateLimiter } from "./external-rate-limit";
import {
  getExternalSkillDefinition,
  getExternalSkillHandler,
} from "./external-skills";
import {
  ensureBuiltinExternalSkillsRegistered,
  loadActiveVenueAgent,
} from "./external-skills-builtin";

export type ExternalSkillsRouterOptions = {
  db: Db;
  chatModel: ChatModel;
  webBaseUrl: string;
  /** Agent Card / 商场 ask 拼 card_url 用的 API 根 */
  apiBaseUrl: string;
  /** 可注入限流器（测试用） */
  rateLimiter?: RateLimiter;
  /** 可注入时钟 */
  now?: () => Date;
  /** C26c：记录「处理中 / 刚回答完」给头像状态用 */
  activity?: AgentActivityTracker;
};


/** 从请求头取 X-Trace-Id；空白或过长视为未提供 */
function readTraceId(headers: Record<string, unknown>): string | null {
  const raw = headers["x-trace-id"];
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 128) {
    return null;
  }
  return trimmed;
}

const bodyAjv = new Ajv({ coerceTypes: false, removeAdditional: false, useDefaults: true });
addFormats(bodyAjv);

export function registerExternalSkillsRoutes(
  app: FastifyInstance,
  options: ExternalSkillsRouterOptions,
): void {
  ensureBuiltinExternalSkillsRegistered();

  const { db, chatModel, webBaseUrl, apiBaseUrl } = options;
  const rateLimiter = options.rateLimiter ?? createRateLimiter();
  const now = options.now ?? (() => new Date());

  app.post<{ Params: { agentId: string; skill: string }; Body: Record<string, unknown> }>(
    "/api/agents/:agentId/skills/:skill",
    {
      schema: {
        params: {
          type: "object",
          required: ["agentId", "skill"],
          additionalProperties: false,
          properties: {
            agentId: { type: "string", format: "uuid" },
            skill: { type: "string", minLength: 1, maxLength: 64 },
          },
        },
        // body 由各能力自己的 schema 再校验；这里先收任意 JSON 对象
        body: {
          type: "object",
        },
      },
    },
    async (request, reply) => {
      const started = Date.now();
      const { agentId, skill } = request.params;
      const args = (request.body ?? {}) as Record<string, unknown>;
      const traceId = readTraceId(request.headers as Record<string, unknown>);

      const venue = await loadActiveVenueAgent(db, agentId);
      if (!venue) {
        // 桌位 / 停用 / 不存在：不泄露，统一 404。无有效凭证时仍尽量记日志。
        const auth = await resolveExternalClient(db, request.headers.authorization);
        await logExternalCall(db, {
          clientId: auth.ok ? auth.client.id : null,
          agentId,
          skill,
          args,
          result: "rejected",
          rejectReason: "agent_not_found",
          durationMs: Date.now() - started,
          traceId,
        });
        reply.code(404).send({ error: "agent_not_found" });
        return;
      }

      const auth = await resolveExternalClient(db, request.headers.authorization);
      if (!auth.ok) {
        const reason =
          auth.reason === "missing_token"
            ? "missing_token"
            : auth.reason === "client_disabled"
              ? "client_disabled"
              : "invalid_token";
        await logExternalCall(db, {
          clientId: null,
          agentId,
          skill,
          args,
          result: "rejected",
          rejectReason: reason,
          durationMs: Date.now() - started,
          traceId,
        });
        reply.code(401).send({ error: "unauthorized" });
        return;
      }

      const client = auth.client;

      if (!rateLimiter.tryConsume(client.id)) {
        await logExternalCall(db, {
          clientId: client.id,
          agentId,
          skill,
          args,
          result: "rejected",
          rejectReason: "rate_limited",
          durationMs: Date.now() - started,
          traceId,
        });
        reply.code(429).send({ error: "rate_limited" });
        return;
      }

      // 跨类型调能力：不在该商家类型注册表 → 404 + 日志
      const definition = getExternalSkillDefinition(venue.businessType, skill);
      if (!definition) {
        await logExternalCall(db, {
          clientId: client.id,
          agentId,
          skill,
          args,
          result: "rejected",
          rejectReason: "skill_not_found",
          durationMs: Date.now() - started,
          traceId,
        });
        reply.code(404).send({ error: "skill_not_found" });
        return;
      }

      if (!client.allowedSkills.includes(skill)) {
        await logExternalCall(db, {
          clientId: client.id,
          agentId,
          skill,
          args,
          result: "rejected",
          rejectReason: "skill_forbidden",
          durationMs: Date.now() - started,
          traceId,
        });
        reply.code(403).send({ error: "skill_forbidden" });
        return;
      }

      const validate = bodyAjv.compile(definition.inputSchema);
      if (!validate(args)) {
        await logExternalCall(db, {
          clientId: client.id,
          agentId,
          skill,
          args,
          result: "rejected",
          rejectReason: "invalid_arguments",
          durationMs: Date.now() - started,
          traceId,
        });
        reply.code(400).send({ error: "invalid_arguments" });
        return;
      }

      const handler = getExternalSkillHandler(skill);
      if (!handler) {
        await logExternalCall(db, {
          clientId: client.id,
          agentId,
          skill,
          args,
          result: "error",
          rejectReason: "handler_missing",
          durationMs: Date.now() - started,
          traceId,
        });
        reply.code(500).send({ error: "internal_error" });
        return;
      }

      const endActivity = options.activity?.begin(agentId);
      try {
        const outcome = await handler(args, {
          db,
          agentId,
          businessType: venue.businessType,
          restaurantId: venue.restaurantId,
          cinemaId: venue.cinemaId,
          mallId: venue.mallId,
          genericMerchantId: venue.genericMerchantId,
          clientId: client.id,
          chatModel,
          webBaseUrl,
          apiBaseUrl,
          now: now(),
        });

        await touchExternalClient(db, client.id, now());
        await logExternalCall(db, {
          clientId: client.id,
          agentId,
          skill,
          args,
          result: outcome.status >= 200 && outcome.status < 300 ? "success" : "rejected",
          rejectReason:
            outcome.status >= 200 && outcome.status < 300
              ? null
              : typeof outcome.body.error === "string"
                ? outcome.body.error
                : "rejected",
          durationMs: Date.now() - started,
          traceId,
        });

        reply.code(outcome.status).send(outcome.body);
      } catch (error) {
        request.log.error(error);
        await logExternalCall(db, {
          clientId: client.id,
          agentId,
          skill,
          args,
          result: "error",
          rejectReason: "internal_error",
          durationMs: Date.now() - started,
          traceId,
        });
        reply.code(500).send({ error: "internal_error" });
      } finally {
        endActivity?.();
      }
    },
  );
}
