import type { Db } from "@agent-code/db";
import Fastify from "fastify";

import { registerAdminRoutes } from "./admin";
import { registerCodeRoutes } from "./codes";

/** 二维码里那条链接的前缀。生成链接的地方一律用传进来的值，不在别处写死地址。 */
const DEFAULT_WEB_BASE_URL = "http://localhost:3000";

export type BuildAppOptions = {
  logger?: boolean;
  /** 传了才注册管理接口；不传就只有 /health */
  db?: Db;
  adminToken?: string;
  webBaseUrl?: string;
};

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
      webBaseUrl: options.webBaseUrl ?? DEFAULT_WEB_BASE_URL,
    });

    // 公开接口，不挂在 /api/admin 下面
    registerCodeRoutes(app, { db: options.db });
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
