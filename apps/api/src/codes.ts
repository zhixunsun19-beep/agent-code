import { resolveCode } from "@agent-code/agent-resolver";
import type { Db } from "@agent-code/db";
import type { FastifyInstance } from "fastify";

/**
 * 公开的扫码解析接口。
 *
 * 挂在 /api/admin 前缀**外面**，不经过管理员 token 校验 —— 扫码的是顾客，没有后台凭据。
 * 故意不写 params schema：格式不合法要返回 404 `code_not_found`（由 resolveCode 判定），
 * 而不是 schema 校验失败导致的 400。
 */
export function registerCodeRoutes(app: FastifyInstance, options: { db: Db }): void {
  const { db } = options;

  app.get<{ Params: { codeId: string } }>("/api/codes/:codeId", async (request, reply) => {
    const result = await resolveCode(db, request.params.codeId);

    if (result.status === "found") {
      reply.send(result.data);
      return;
    }

    if (result.status === "disabled") {
      reply.code(410).send({ error: "code_disabled" });
      return;
    }

    reply.code(404).send({ error: "code_not_found" });
  });
}
