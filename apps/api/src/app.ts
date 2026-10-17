import { createFakeChatModel, type ChatModel } from "@agent-code/agent-core";
import type { Db } from "@agent-code/db";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import Fastify from "fastify";

import { createAgentActivityTracker, type AgentActivityTracker } from "./agent-activity";
import { registerMessageSendRoute } from "./a2a-message";
import { registerAgentStatusRoutes } from "./agent-status";
import { registerAdminRoutes } from "./admin";
import { registerAgentCardRoutes } from "./agent-card";
import { registerAssistantPlanRoutes } from "./assistant/plan-routes";
import { registerAssistantRoutes } from "./assistant/routes";
import { registerPersonalRoutes } from "./personal/routes";
import { registerCodeRoutes } from "./codes";
import { registerConversationRoutes } from "./conversation";
import type { RateLimiter } from "./external-rate-limit";
import { registerExternalSkillsRoutes } from "./external-skills-router";
import { registerMenuRoutes } from "./menu";
import { registerOrderRoutes } from "./orders";
import { wireTicketOccupiedSeatsLoader } from "./cinema-tickets";
import { registerReservationConfirmRoutes } from "./reservation-confirm";
import { registerSessionRoutes } from "./sessions";
import { registerStaffRoutes } from "./staff";
import { registerTicketConfirmRoutes } from "./ticket-confirm";

/** 二维码里那条链接的前缀。生成链接的地方一律用传进来的值，不在别处写死地址。 */
const DEFAULT_WEB_BASE_URL = "http://localhost:3000";
/** Agent Card / 发现入口里写的 API 根地址 */
const DEFAULT_API_BASE_URL = "http://localhost:4000";

export type BuildAppOptions = {
  logger?: boolean;
  /** 传了才注册管理接口；不传就只有 /health */
  db?: Db;
  adminToken?: string;
  webBaseUrl?: string;
  /** Agent Card 里写的 API 根；默认 http://localhost:4000 */
  apiBaseUrl?: string;
  /** 不传就用假模型 —— 测试和默认启动都不会联网、不需要 key */
  chatModel?: ChatModel;
  /** 外部能力限流器（测试可注入更小限额） */
  externalRateLimiter?: RateLimiter;
  /** C28c：商场 message:send 的限流器（测试可注入；默认每凭证每分钟 30 次，环境变量 MALL_MESSAGE_RATE_LIMIT 可改） */
  messageRateLimiter?: RateLimiter;
  /** message:send 认证前的按 IP 限流器（测试可注入；默认每 IP 每分钟 300，MALL_MESSAGE_IP_RATE_LIMIT 可改） */
  messageIpRateLimiter?: RateLimiter;
  /** 外部能力可注入时钟 */
  externalNow?: () => Date;
  /** C26c：头像状态接口的限流器 / 活动记录（测试可注入） */
  agentStatusRateLimiter?: RateLimiter;
  /**
   * 是否信任反向代理传来的 X-Forwarded-For（Fastify 的 trustProxy）。
   * 默认 false（安全）：一律用 TCP 连接的真实对端地址，外部伪造 X-Forwarded-For 无效。
   * 部署在 Next 转发后面时传 "loopback"：只有「直连对端是本机回环地址」时才采用该头，
   * 并从右往左取第一个不受信的地址，所以请求里自带的伪造前缀没用。
   */
  trustProxy?: boolean | string | string[];
  agentActivity?: AgentActivityTracker;
  /** 私人助理对外 HTTP 的 fetch（测试用 inject 模拟） */
  assistantFetch?: typeof fetch;
  /** 私人助理凭证覆盖（测试用） */
  assistantClientToken?: string | null;
  /** 仓库根目录（读 .local/assistant-token） */
  repoRoot?: string;
  /** C21f：可注入私人助理超时（测试用） */
  assistantModelTimeoutMs?: number;
  assistantMerchantTimeoutMs?: number;
  assistantTotalTimeoutMs?: number;
  /** 个人 Agent 页面根，默认 http://localhost:3002 */
  personalWebBaseUrl?: string;
  /** 个人 Agent 凭证覆盖（测试用）；不传则读 .local/personal-token */
  personalClientToken?: string | null;
  /** 个人 Agent 对外 HTTP（测试用）；默认同 assistantFetch */
  personalFetch?: typeof fetch;
};

/**
 * 自定义校验器：两个 Ajv 实例，配置只差 `coerceTypes`。
 *
 * - **请求体**用 `coerceTypes: false`：这样 `{ codeId: 123 }` 会老老实实报 400，
 *   而不是被悄悄转成 `"123"` 蒙混过关。
 * - **网址参数**（params / querystring / headers）用 `coerceTypes: "array"`，和 Fastify
 *   默认一致 —— 以后 `?limit=10` 这类要靠自动转换才能当数字用，不能一起关掉。
 *
 * 两边都 `addFormats`，现有接口的 `format: "uuid"` 依赖它；都 `removeAdditional: false`，
 * 让 `additionalProperties: false` 真的能返回 400（替换掉原来的 `ajv.customOptions`）。
 */
function createValidatorCompiler() {
  const shared = { removeAdditional: false, useDefaults: true } as const;

  const bodyAjv = new Ajv({ ...shared, coerceTypes: false });
  addFormats(bodyAjv);

  const urlAjv = new Ajv({ ...shared, coerceTypes: "array" });
  addFormats(urlAjv);

  // 参数类型交给 Fastify 上下文推导，只把 schema 收窄成对象再交给 Ajv
  return ({ schema, httpPart }: { schema: unknown; httpPart?: string }) => {
    const ajv = httpPart === "body" ? bodyAjv : urlAjv;

    return ajv.compile(schema as Record<string, unknown>);
  };
}

/**
 * 创建 Fastify 实例并注册路由，但不监听端口。
 * 测试里可以直接用 app.inject() 发请求，不需要先起服务。
 */
export function buildApp(options: BuildAppOptions = {}) {
  const app = Fastify({
    logger: options.logger ?? true,
    // Fastify 默认路径参数超过 100 字符就直接回它自带的 404，格式和我们不一致。
    // 放开到 1000，超长的码也能走到我们的接口里，统一回 code_not_found。
    // 注意：必须放在 routerOptions 下 —— 顶层的 maxParamLength 在 fastify@5 已弃用
    // （每次实例化都会打 FSTDEP022 警告），fastify@6 会移除。
    routerOptions: { maxParamLength: 1000 },
    trustProxy: options.trustProxy ?? false,
  });

  app.setValidatorCompiler(createValidatorCompiler());

  app.get("/health", async () => {
    return { ok: true };
  });

  if (options.db) {
    wireTicketOccupiedSeatsLoader();

    registerAdminRoutes(app, {
      db: options.db,
      adminToken: options.adminToken ?? "",
      webBaseUrl: options.webBaseUrl ?? DEFAULT_WEB_BASE_URL,
    });

    // 公开接口，不挂在 /api/admin 下面
    registerCodeRoutes(app, { db: options.db });
    registerSessionRoutes(app, { db: options.db });
    registerMenuRoutes(app, { db: options.db });
    registerOrderRoutes(app, { db: options.db });
    registerStaffRoutes(app, { db: options.db });
    registerConversationRoutes(app, {
      db: options.db,
      chatModel: options.chatModel ?? createFakeChatModel(),
    });
    registerAgentCardRoutes(app, {
      db: options.db,
      apiBaseUrl: options.apiBaseUrl ?? DEFAULT_API_BASE_URL,
    });
    const agentActivity = options.agentActivity ?? createAgentActivityTracker();
    registerAgentStatusRoutes(app, {
      db: options.db,
      activity: agentActivity,
      rateLimiter: options.agentStatusRateLimiter,
      now: options.externalNow,
    });
    registerExternalSkillsRoutes(app, {
      activity: agentActivity,
      db: options.db,
      chatModel: options.chatModel ?? createFakeChatModel(),
      webBaseUrl: options.webBaseUrl ?? DEFAULT_WEB_BASE_URL,
      apiBaseUrl: options.apiBaseUrl ?? DEFAULT_API_BASE_URL,
      rateLimiter: options.externalRateLimiter,
      now: options.externalNow,
    });
    registerMessageSendRoute(app, {
      db: options.db,
      chatModel: options.chatModel ?? createFakeChatModel(),
      apiBaseUrl: options.apiBaseUrl ?? DEFAULT_API_BASE_URL,
      rateLimiter: options.messageRateLimiter,
      ipRateLimiter: options.messageIpRateLimiter,
      now: options.externalNow,
      activity: agentActivity,
    });
    registerReservationConfirmRoutes(app, {
      db: options.db,
      now: options.externalNow,
    });
    registerTicketConfirmRoutes(app, {
      db: options.db,
      now: options.externalNow,
    });
    registerAssistantRoutes(app, {
      chatModel: options.chatModel ?? createFakeChatModel(),
      apiBaseUrl: options.apiBaseUrl ?? DEFAULT_API_BASE_URL,
      webBaseUrl: options.webBaseUrl ?? DEFAULT_WEB_BASE_URL,
      db: options.db,
      fetchImpl: options.assistantFetch,
      clientTokenOverride: options.assistantClientToken,
      repoRoot: options.repoRoot,
      now: options.externalNow,
      modelTimeoutMs: options.assistantModelTimeoutMs,
      merchantTimeoutMs: options.assistantMerchantTimeoutMs,
      totalTimeoutMs: options.assistantTotalTimeoutMs,
    });
    registerAssistantPlanRoutes(app, {
      db: options.db,
      apiBaseUrl: options.apiBaseUrl ?? DEFAULT_API_BASE_URL,
      webBaseUrl: options.webBaseUrl ?? DEFAULT_WEB_BASE_URL,
      fetchImpl: options.assistantFetch,
      clientTokenOverride: options.assistantClientToken,
      repoRoot: options.repoRoot,
      now: options.externalNow,
    });
    registerPersonalRoutes(app, {
      db: options.db,
      chatModel: options.chatModel ?? createFakeChatModel(),
      apiBaseUrl: options.apiBaseUrl ?? DEFAULT_API_BASE_URL,
      webBaseUrl: options.webBaseUrl ?? DEFAULT_WEB_BASE_URL,
      personalWebBaseUrl: options.personalWebBaseUrl,
      fetchImpl: options.personalFetch ?? options.assistantFetch,
      clientTokenOverride: options.personalClientToken,
      repoRoot: options.repoRoot,
      now: options.externalNow,
      modelTimeoutMs: options.assistantModelTimeoutMs,
      merchantTimeoutMs: options.assistantMerchantTimeoutMs,
      totalTimeoutMs: options.assistantTotalTimeoutMs,
    });
  }

  // 统一错误响应体：{ error: "..." }
  app.setErrorHandler((error, request, reply) => {
    // Fastify v5 把这里的 error 推导成 unknown，先收窄再取字段
    const failure = error as { validation?: unknown; statusCode?: number };

    if (failure.validation) {
      reply.code(400).send({ error: "invalid_request" });
      return;
    }

    const statusCode = typeof failure.statusCode === "number" ? failure.statusCode : 500;

    if (statusCode >= 500) {
      request.log.error(error);
      reply.code(500).send({ error: "internal_error" });
      return;
    }

    reply.code(statusCode).send({ error: "request_failed" });
  });

  return app;
}
