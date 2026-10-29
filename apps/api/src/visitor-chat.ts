/**
 * C34h：chatbot 转发过来的匿名商场对话。
 * visitor 只从 httpOnly cookie 取再哈希；请求体/请求头里的编号一律忽略。
 */

import { createFakeEmbeddingProvider, type ChatModel, type EmbeddingProvider } from "@agent-code/agent-core";
import type { Db } from "@agent-code/db";
import type { FastifyInstance } from "fastify";

import { loadActiveMall, resolveActiveMallId } from "./active-mall";
import { createRateLimiter, type RateLimiter } from "./external-rate-limit";
import { charLength } from "./mall-ask-rules";
import { isValidSessionId } from "./mall-memory";
import { runMallAsk } from "./mall-skills";
import { hashVisitorId, isVisitorIdShape, readVisitorIdFromCookieHeader, VISITOR_COOKIE } from "./visitor-id";
import {
  buildMemoryPromptBlock,
  loadOpeningRecap,
  searchMemory,
} from "./visitor-memory-search";
import { writeVisitorMemory } from "./visitor-memory-write";
import { neutralizeShopText } from "./shop-faq";

export const VISITOR_CHAT_DEFAULT_IP_RATE_LIMIT = 60;

/** 清洗后为空时给用户看的固定话，绝不回退毒原文 */
export const EMPTY_VISITOR_REPLY = "暂时没有合适的回答。";

export function resolveVisitorChatIpRateLimit(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env.MALL_VISITOR_CHAT_IP_RATE_LIMIT;
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : VISITOR_CHAT_DEFAULT_IP_RATE_LIMIT;
}

export type VisitorChatOptions = {
  db: Db;
  chatModel: ChatModel;
  apiBaseUrl: string;
  ipRateLimiter?: RateLimiter;
  now?: () => Date;
  embedding?: EmbeddingProvider;
};

function cookieFromRequest(request: { cookies?: Record<string, string>; headers: Record<string, unknown> }): string | null {
  const fromFastify = request.cookies?.[VISITOR_COOKIE];
  if (isVisitorIdShape(fromFastify)) return fromFastify ?? null;
  const header = request.headers.cookie;
  return readVisitorIdFromCookieHeader(typeof header === "string" ? header : undefined);
}

function clientIp(request: { ip: string; headers: Record<string, unknown> }): string {
  const ip = request.ip;
  const loopback = ip === "127.0.0.1" || ip === "::1" || ip === ":ffff:127.0.0.1";
  if (loopback) {
    const forwarded = request.headers["x-forwarded-for"];
    if (typeof forwarded === "string" && forwarded.trim()) {
      return forwarded.split(",")[0]!.trim();
    }
  }
  return ip;
}

export function registerVisitorChatRoute(app: FastifyInstance, options: VisitorChatOptions): void {
  const ipRateLimiter =
    options.ipRateLimiter ?? createRateLimiter({ limit: resolveVisitorChatIpRateLimit() });

  app.post<{ Body: { message?: string; session_id?: string; visitor_id?: string; agent_id?: string } }>(
    "/api/mall/visitor-chat",
    {
      schema: {
        body: {
          type: "object",
          required: ["message"],
          additionalProperties: false,
          properties: {
            message: { type: "string", minLength: 1, maxLength: 200 },
            session_id: { type: "string", pattern: "^[A-Za-z0-9_-]{8,64}$" },
            visitor_id: { type: "string" },
            agent_id: { type: "string", format: "uuid" },
          },
        },
      },
    },
    async (request, reply) => {
      const ip = clientIp(request);
      if (!ipRateLimiter.tryConsume(`visitor-chat:${ip}`)) {
        reply.code(429).send({ error: "rate_limited" });
        return;
      }

      const rawVisitor = cookieFromRequest(request);
      if (!rawVisitor) {
        reply.code(400).send({ error: "visitor_missing" });
        return;
      }
      const visitorHash = hashVisitorId(rawVisitor);
      const question = String(request.body.message ?? "").trim();
      if (!question || charLength(question) > 200) {
        reply.code(400).send({ error: "invalid_request" });
        return;
      }
      const sessionId = isValidSessionId(request.body.session_id) ? request.body.session_id : null;
      const scanned =
        typeof request.body.agent_id === "string" && request.body.agent_id
          ? `（顾客刚扫码进入门店 Agent ${request.body.agent_id}）`
          : "";

      try {
        const embedding = options.embedding ?? createFakeEmbeddingProvider();
        const activeMall = await loadActiveMall(options.db);
        const mallId = activeMall?.id ?? resolveActiveMallId();
        const mallAgentId = activeMall?.agent_id ?? undefined;
        const hits = await searchMemory({
          db: options.db,
          embedding,
          visitorId: visitorHash,
          mallAgentId,
          query: question,
        });
        const extraSystem = buildMemoryPromptBlock(hits);
        const result = await runMallAsk({
          db: options.db,
          chatModel: options.chatModel,
          mallId,
          apiBaseUrl: options.apiBaseUrl,
          question: scanned ? `${question}${scanned}` : question,
          now: options.now?.(),
          clientId: visitorHash,
          sessionId,
          extraSystem,
        });
        const safeReply = neutralizeShopText(result.reply) || EMPTY_VISITOR_REPLY;
        reply.send({
          reply: safeReply,
          answer: neutralizeShopText(result.answer) || EMPTY_VISITOR_REPLY,
          merchants: result.merchants,
          followups: result.followups,
          rejected_tools: result.rejected_tools,
          visitor_bound: true,
        });
        void writeVisitorMemory({
          db: options.db,
          chatModel: options.chatModel,
          embedding,
          visitorHash,
          mallAgentId,
          mallId,
          apiBaseUrl: options.apiBaseUrl,
          userText: question,
          assistantText: result.reply,
          now: options.now?.(),
        }).catch((error) => {
          request.log.error(error);
        });
      } catch (error) {
        request.log.error(error);
        reply.code(502).send({
          error: "upstream_error",
          reply: "商场暂时答不上来，请稍后再试。",
        });
      }
    },
  );

  app.get("/api/mall/visitor-recap", async (request, reply) => {
    const rawVisitor = cookieFromRequest(request);
    if (!rawVisitor) {
      reply.code(400).send({ error: "visitor_missing" });
      return;
    }
    const visitorHash = hashVisitorId(rawVisitor);
    const recap = await loadOpeningRecap({
      db: options.db,
      visitorId: visitorHash,
    });
    reply.send({ recap });
  });
}
