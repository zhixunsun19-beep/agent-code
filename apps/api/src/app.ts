import Fastify from "fastify";

export type BuildAppOptions = {
  logger?: boolean;
};

/**
 * 创建 Fastify 实例并注册路由，但不监听端口。
 * 测试里可以直接用 app.inject() 发请求，不需要先起服务。
 */
export function buildApp(options: BuildAppOptions = {}) {
  const app = Fastify({
    logger: options.logger ?? true,
  });

  app.get("/health", async () => {
    return { ok: true };
  });

  return app;
}
