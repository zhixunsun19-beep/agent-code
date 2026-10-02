import type { Db } from "@agent-code/db";
import Fastify from "fastify";

import { registerAdminRoutes } from "./admin";

export type BuildAppOptions = {
  logger?: boolean;
  /** 传了才注册管理接口；不传就只有 /health */
  db?: Db;
  adminToken?: string;
};

/**
 * 创建 Fastify 实例并注册路由，但不监听端口。
 * 测试里可以直接用 app.inject() 发请求，不需要先起服务。
 */
export function buildApp(options: BuildAppOptions = {}) {
  const app = Fastify({
    logger: options.logger ?? true,
    // Fastify 默认 removeAdditional: true 会悄悄丢掉多余字段，这里关掉，
    // 配合 body schema 的 additionalProperties: false，让多余字段直接 400。
    ajv: { customOptions: { removeAdditional: false } },
  });

  app.get("/health", async () => {
    return { ok: true };
  });

  if (options.db) {
    registerAdminRoutes(app, {
      db: options.db,
      adminToken: options.adminToken ?? "",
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
