/**
 * C28c：外部只读提问入口 —— 形状靠近 A2A 的 `POST /message:send`，但只支持文本问答。
 *
 * - 必须带凭证（复用外部凭证机制，凭证要勾选 ask）；无 / 错 / 停用 → 401。
 * - 每凭证每分钟限流（默认 30，可配置）→ 429。
 * - 文本超过 200 字 / 非文本内容 → 400。
 * - 全程只读：商场走只读工具；薄店家 generic 只读名片/外链。问到下单付款一律拒绝。
 * - 每次调用写日志：凭证 id、问题摘要（已打码）、用了哪些只读工具；绝不写凭证明文（路由里根本不碰它）。
 * 不实现 Task / 流式 / 推送：响应永远是直接回一条 Message。
 */

import { randomUUID } from "node:crypto";

import type { ChatModel } from "@agent-code/agent-core";
import type { Db } from "@agent-code/db";
import type { FastifyInstance } from "fastify";

import {
  MESSAGE_SEND_DEFAULT_RATE_LIMIT,
  MESSAGE_SEND_MAX_CHARS,
} from "./a2a-card";
import type { AgentActivityTracker } from "./agent-activity";
import { resolveExternalClient, touchExternalClient } from "./external-auth";
import { logExternalCall } from "./external-call-log";
import { createRateLimiter, type RateLimiter } from "./external-rate-limit";
import { loadActiveVenueAgent } from "./external-skills-builtin";
import { runGenericAsk } from "./generic-skills";
import { summarizeQuestion } from "./mall-ask-rules";
import { isValidSessionId } from "./mall-memory";
import { runMallAsk } from "./mall-skills";

export const MESSAGE_SEND_SKILL_LOG_NAME = "message:send";
/** 需要凭证勾选的能力：和商场 ask 同一个 */
export const MESSAGE_SEND_REQUIRED_SKILL = "ask";

export type MessageSendOptions = {
  db: Db;
  chatModel: ChatModel;
  apiBaseUrl: string;
  /** 可注入限流器（测试用）；不传就按环境变量 MALL_MESSAGE_RATE_LIMIT（默认 30）建一个 */
  rateLimiter?: RateLimiter;
  /** 认证之前的「按 IP」限流（防无凭证洪水）；不传就按 MALL_MESSAGE_IP_RATE_LIMIT（默认 300/分钟）建一个 */
  ipRateLimiter?: RateLimiter;
  now?: () => Date;
  activity?: AgentActivityTracker;
};

export const MESSAGE_SEND_DEFAULT_IP_RATE_LIMIT = 300;

/** 洪水计数：401 / IP 限流只计数、不写库（写库会让攻击者白嫖磁盘） */
export const messageSendStats = { unauthorized: 0, ipLimited: 0 };

export function resolveMessageIpRateLimit(env: Record<string, string | undefined> = process.env): number {
  const raw = env.MALL_MESSAGE_IP_RATE_LIMIT;
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : MESSAGE_SEND_DEFAULT_IP_RATE_LIMIT;
}

/** 每分钟限额：环境变量 MALL_MESSAGE_RATE_LIMIT，非正整数就用默认 30 */
export function resolveMessageRateLimit(env: Record<string, string | undefined> = process.env): number {
  const raw = env.MALL_MESSAGE_RATE_LIMIT;
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : MESSAGE_SEND_DEFAULT_RATE_LIMIT;
}

type PartInput = { text?: unknown; raw?: unknown; url?: unknown; data?: unknown };

type ParsedMessage =
  | { ok: true; text: string; contextId: string | null }
  | { ok: false; status: number; error: string; message: string };

/** 只认文本；不认的内容类型 / 过长 / 带 taskId 都明确拒绝 */
export function parseSendMessageBody(body: unknown): ParsedMessage {
  const message = (body as { message?: unknown } | null)?.message;
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return { ok: false, status: 400, error: "invalid_message", message: "缺少 message 对象" };
  }
  const m = message as {
    role?: unknown;
    parts?: unknown;
    contextId?: unknown;
    taskId?: unknown;
    messageId?: unknown;
  };
  if (m.role !== undefined && m.role !== "ROLE_USER") {
    return { ok: false, status: 400, error: "invalid_message", message: "role 只能是 ROLE_USER" };
  }
  if (m.messageId !== undefined && (typeof m.messageId !== "string" || m.messageId.length > 128)) {
    return { ok: false, status: 400, error: "invalid_message", message: "messageId 不合法" };
  }
  if (m.taskId !== undefined && m.taskId !== null && m.taskId !== "") {
    // 我们不做 Task：带 taskId 就是引用不存在的任务
    return { ok: false, status: 404, error: "task_not_found", message: "本入口不支持 Task" };
  }
  if (!Array.isArray(m.parts) || m.parts.length === 0 || m.parts.length > 10) {
    return { ok: false, status: 400, error: "invalid_message", message: "parts 需要 1~10 个" };
  }
  const texts: string[] = [];
  for (const part of m.parts as PartInput[]) {
    if (!part || typeof part !== "object") {
      return { ok: false, status: 400, error: "invalid_message", message: "part 不合法" };
    }
    if (part.raw !== undefined || part.url !== undefined || part.data !== undefined) {
      return {
        ok: false,
        status: 400,
        error: "unsupported_content_type",
        message: "只支持文本（text）内容",
      };
    }
    if (typeof part.text !== "string") {
      return { ok: false, status: 400, error: "invalid_message", message: "part 需要 text" };
    }
    texts.push(part.text);
  }
  const text = texts.join("\n").trim();
  if (!text) {
    return { ok: false, status: 400, error: "invalid_message", message: "问题不能为空" };
  }
  if ([...text].length > MESSAGE_SEND_MAX_CHARS) {
    return {
      ok: false,
      status: 400,
      error: "question_too_long",
      message: `问题最多 ${MESSAGE_SEND_MAX_CHARS} 字`,
    };
  }
  let contextId: string | null = null;
  if (m.contextId !== undefined && m.contextId !== null && m.contextId !== "") {
    if (!isValidSessionId(m.contextId)) {
      // A2A：不能接受客户端给的 contextId 时必须拒绝，不能悄悄换一个
      return {
        ok: false,
        status: 400,
        error: "invalid_context_id",
        message: "contextId 只能是 8~64 位字母数字下划线横线",
      };
    }
    contextId = m.contextId;
  }
  return { ok: true, text, contextId };
}

export function registerMessageSendRoute(app: FastifyInstance, options: MessageSendOptions): void {
  const { db, chatModel, apiBaseUrl } = options;
  const rateLimiter =
    options.rateLimiter ?? createRateLimiter({ limit: resolveMessageRateLimit() });
  const ipLimiter =
    options.ipRateLimiter ?? createRateLimiter({ limit: resolveMessageIpRateLimit() });
  const now = options.now ?? (() => new Date());

  // A2A 规范里的媒体类型是 application/a2a+json，当普通 JSON 收
  app.addContentTypeParser(
    "application/a2a+json",
    { parseAs: "string" },
    (_request, payload, done) => {
      try {
        done(null, payload ? JSON.parse(String(payload)) : {});
      } catch (error) {
        done(error as Error, undefined);
      }
    },
  );

  app.post<{ Params: { agentId: string }; Body: unknown }>(
    // `::` 是 Fastify 路由里「字面冒号」的写法，实际路径是 .../message:send
    "/api/agents/:agentId/message::send",
    {
      schema: {
        params: {
          type: "object",
          required: ["agentId"],
          additionalProperties: false,
          properties: { agentId: { type: "string", format: "uuid" } },
        },
      },
    },
    async (request, reply) => {
      const started = Date.now();
      const { agentId } = request.params;
      const parsed = parseSendMessageBody(request.body);
      const summary = parsed.ok ? summarizeQuestion(parsed.text) : null;
      const baseLog = {
        agentId,
        skill: MESSAGE_SEND_SKILL_LOG_NAME,
      };
      const rejectWith = async (
        status: number,
        error: string,
        message: string,
        clientId: string | null,
        logAgentId: string | null = agentId,
      ) => {
        await logExternalCall(db, {
          ...baseLog,
          agentId: logAgentId,
          clientId,
          args: { question_summary: summary, tools_used: [] },
          result: "rejected",
          rejectReason: error,
          durationMs: Date.now() - started,
        });
        reply.code(status).send({ error, message });
      };

      // 1) 认证之前先按 IP 限流：无凭证洪水也会被挡住，而且不写库
      if (!ipLimiter.tryConsume(`ip:${request.ip}`)) {
        messageSendStats.ipLimited += 1;
        reply.header("retry-after", "60");
        reply.code(429).send({ error: "rate_limited", message: "请求太频繁，请稍后再试" });
        return;
      }

      // 2) 先认证再查 agent：没凭证时，存在和不存在的 agent id 回应完全一样（都是 401）
      const auth = await resolveExternalClient(db, request.headers.authorization);
      if (!auth.ok) {
        // 401 不落库，只计数（日志表会被无凭证请求撑爆）
        messageSendStats.unauthorized += 1;
        reply.header("www-authenticate", 'Bearer realm="mall-message-send"');
        reply.code(401).send({ error: "unauthorized", message: "缺少或无效的凭证" });
        return;
      }
      const client = auth.client;

      const venue = await loadActiveVenueAgent(db, agentId);
      const isMall = Boolean(venue && venue.businessType === "mall" && venue.mallId);
      const isGeneric = Boolean(venue && venue.businessType === "generic" && venue.genericMerchantId);
      if (!isMall && !isGeneric) {
        // agent 不存在时 external_calls 的外键放不下这个 id，日志里 agent 记空
        await rejectWith(404, "agent_not_found", "没有这个商场 Agent", client.id, venue ? agentId : null);
        return;
      }

      if (!client.allowedSkills.includes(MESSAGE_SEND_REQUIRED_SKILL)) {
        await rejectWith(403, "skill_forbidden", "这个凭证没有勾选 ask 能力", client.id);
        return;
      }

      if (!rateLimiter.tryConsume(client.id)) {
        reply.header("retry-after", "60");
        await rejectWith(429, "rate_limited", "提问太频繁，请稍后再试", client.id);
        return;
      }

      if (!parsed.ok) {
        await rejectWith(parsed.status, parsed.error, parsed.message, client.id);
        return;
      }

      const contextId = parsed.contextId ?? randomUUID();
      const toolsUsed: string[] = [];
      const endActivity = options.activity?.begin(agentId);
      try {
        if (isGeneric && venue?.genericMerchantId) {
          const result = await runGenericAsk({
            db,
            agentId,
            genericMerchantId: venue.genericMerchantId,
            apiBaseUrl,
            question: parsed.text,
            now: now(),
          });
          if (!result) {
            await rejectWith(404, "agent_not_found", "没有这个商场 Agent", client.id, agentId);
            return;
          }
          toolsUsed.push(...result.tools_used);

          await touchExternalClient(db, client.id, now());
          await logExternalCall(db, {
            ...baseLog,
            clientId: client.id,
            args: { question_summary: summary, tools_used: toolsUsed },
            result: "success",
            durationMs: Date.now() - started,
          });

          reply.send({
            message: {
              messageId: randomUUID(),
              contextId,
              role: "ROLE_AGENT",
              parts: [
                { text: result.reply },
                {
                  data: {
                    merchants: result.merchants,
                    followups: result.followups,
                    rejected_tools: result.rejected_tools,
                  },
                  mediaType: "application/json",
                },
              ],
            },
          });
          return;
        }

        const result = await runMallAsk({
          db,
          chatModel,
          mallId: venue!.mallId as string,
          apiBaseUrl,
          question: parsed.text,
          now: now(),
          clientId: client.id,
          sessionId: contextId,
          onToolCall: (name) => {
            if (!toolsUsed.includes(name)) toolsUsed.push(name);
          },
        });

        await touchExternalClient(db, client.id, now());
        await logExternalCall(db, {
          ...baseLog,
          clientId: client.id,
          args: { question_summary: summary, tools_used: toolsUsed },
          result: "success",
          durationMs: Date.now() - started,
        });

        reply.send({
          message: {
            messageId: randomUUID(),
            contextId,
            role: "ROLE_AGENT",
            parts: [
              { text: result.reply },
              {
                data: {
                  merchants: result.merchants,
                  followups: result.followups,
                  rejected_tools: result.rejected_tools,
                  ...(result.needs_clarification ? { needs_clarification: true } : {}),
                  ...(result.resolved_merchant ? { resolved_merchant: result.resolved_merchant } : {}),
                  ...(result.asked_shop ? { asked_shop: result.asked_shop } : {}),
                  ...(result.asked_shops ? { asked_shops: result.asked_shops } : {}),
                  ...(result.shop_qa ? { shop_qa: result.shop_qa } : {}),
                  ...(result.truncated_questions ? { truncated_questions: true } : {}),
                  ...(result.compare_blocks ? { compare_blocks: result.compare_blocks } : {}),
                  ...(result.difference_summary ? { difference_summary: result.difference_summary } : {}),
                },
                mediaType: "application/json",
              },
            ],
          },
        });
      } catch (error) {
        request.log.error(error);
        await logExternalCall(db, {
          ...baseLog,
          clientId: client.id,
          args: { question_summary: summary, tools_used: toolsUsed },
          result: "error",
          rejectReason: "internal_error",
          durationMs: Date.now() - started,
        });
        reply.code(500).send({ error: "internal_error", message: "商场暂时没答上来" });
      } finally {
        endActivity?.();
      }
    },
  );
}
