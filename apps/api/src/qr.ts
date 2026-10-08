import { resolveCode } from "@agent-code/agent-resolver";
import { agentCodes, agents, tables, type Db } from "@agent-code/db";
import { buildCodeUrl, buildQrZip, generateQrPng, qrFileName } from "@agent-code/qr";
import { and, asc, eq } from "drizzle-orm";

import { DEFAULT_SEED_RESTAURANT_ID } from "./admin-menu";
import type { FastifyInstance } from "fastify";

type QrRouteOptions = {
  db: Db;
  webBaseUrl: string;
};

/**
 * 二维码下载接口。
 *
 * `scope` 是 admin.ts 里那个 /api/admin 封装作用域，所以这里只写相对路径，
 * 管理员 token 校验直接沿用外层已有的 onRequest 钩子，不另写一套。
 */
export function registerQrRoutes(scope: FastifyInstance, options: QrRouteOptions): void {
  const { db, webBaseUrl } = options;

  scope.get<{ Params: { codeId: string } }>(
    "/codes/:codeId/qr.png",
    async (request, reply) => {
      const { codeId } = request.params;

      // 状态判断和公开的 /api/codes/:codeId 保持一致
      const result = await resolveCode(db, codeId);

      if (result.status === "not_found") {
        reply.code(404).send({ error: "code_not_found" });
        return;
      }

      if (result.status === "disabled") {
        reply.code(410).send({ error: "code_disabled" });
        return;
      }

      if (result.data.restaurant.id !== DEFAULT_SEED_RESTAURANT_ID) {
        reply.code(404).send({ error: "code_not_found" });
        return;
      }

      const png = await generateQrPng(buildCodeUrl(webBaseUrl, codeId));
      reply.header("content-type", "image/png").send(png);
    },
  );

  scope.get("/qr/batch.zip", async (_request, reply) => {
    // 只取默认演示餐厅「码 active 且助手也 active」的码（与单张下载范围一致）
    const rows = await db
      .select({ codeId: agentCodes.codeId, tableLabel: tables.label })
      .from(agentCodes)
      .innerJoin(agents, eq(agents.id, agentCodes.agentId))
      .leftJoin(tables, eq(tables.id, agents.tableId))
      .where(
        and(
          eq(agentCodes.status, "active"),
          eq(agents.status, "active"),
          eq(agents.restaurantId, DEFAULT_SEED_RESTAURANT_ID),
        ),
      )
      .orderBy(asc(agentCodes.codeId));

    const files: Array<{ name: string; png: Buffer }> = [];

    for (const row of rows) {
      files.push({
        name: qrFileName(row.tableLabel ?? null, row.codeId),
        png: await generateQrPng(buildCodeUrl(webBaseUrl, row.codeId)),
      });
    }

    const zip = await buildQrZip(files);

    reply
      .header("content-type", "application/zip")
      .header("content-disposition", 'attachment; filename="agent-code-qr.zip"')
      .send(zip);
  });
}
