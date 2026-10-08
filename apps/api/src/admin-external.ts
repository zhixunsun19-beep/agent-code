import {
  externalCalls,
  externalClients,
  type Db,
} from "@agent-code/db";
import { desc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
// eq already imported — used for optional trace_id filter

import {
  generateExternalToken,
  hashToken,
  TOKEN_PREFIX_LENGTH,
} from "./external-auth";
import {
  listExternalSkillNames,
  listExternalSkillsGrouped,
} from "./external-skills";

export type AdminExternalOptions = {
  db: Db;
};

const DISABLED = Buffer.from("64697361626c6564", "hex").toString() as "disabled";

type CreateClientBody = {
  name: string;
  allowedSkills?: string[];
};

type UpdateClientBody = {
  status: "active" | "disabled";
};

export function registerAdminExternalRoutes(
  app: FastifyInstance,
  options: AdminExternalOptions,
): void {
  const { db } = options;
  // 挂在已有 /api/admin 鉴权 scope 内：由 registerAdminRoutes 调用方传入已鉴权的 scope
  // 这里直接注册在传入的 app 上（实际是 admin 子 scope）
  void app;

  // 本文件导出的是「往 admin scope 上挂」的函数；见 registerOnAdminScope
}

/** 在已通过 ADMIN_TOKEN 校验的 admin scope 上挂路由 */
export function registerAdminExternalOnScope(
  scope: FastifyInstance,
  db: Db,
): void {
  scope.get("/external-clients", async () => {
    const rows = await db
      .select({
        id: externalClients.id,
        name: externalClients.name,
        tokenPrefix: externalClients.tokenPrefix,
        allowedSkills: externalClients.allowedSkills,
        status: externalClients.status,
        lastUsedAt: externalClients.lastUsedAt,
        createdAt: externalClients.createdAt,
      })
      .from(externalClients)
      .orderBy(desc(externalClients.createdAt));

    return {
      clients: rows.map((row) => ({
        id: row.id,
        name: row.name,
        token_prefix: row.tokenPrefix,
        allowed_skills: row.allowedSkills,
        status: row.status,
        last_used_at: row.lastUsedAt?.toISOString() ?? null,
        created_at: row.createdAt.toISOString(),
      })),
      available_skills: listExternalSkillNames(),
      available_skills_by_type: listExternalSkillsGrouped(),
    };
  });

  scope.post<{ Body: CreateClientBody }>(
    "/external-clients",
    {
      schema: {
        body: {
          type: "object",
          required: ["name"],
          additionalProperties: false,
          properties: {
            name: { type: "string", minLength: 1, maxLength: 80 },
            allowedSkills: {
              type: "array",
              items: { type: "string", minLength: 1, maxLength: 64 },
              maxItems: 32,
            },
          },
        },
      },
    },
    async (request, reply) => {
      const name = request.body.name.trim();
      if (!name) {
        reply.code(400).send({ error: "invalid_name" });
        return;
      }

      const allSkills = listExternalSkillNames();
      const allowed =
        request.body.allowedSkills && request.body.allowedSkills.length > 0
          ? request.body.allowedSkills.filter((skill) => allSkills.includes(skill))
          : [...allSkills];

      const token = generateExternalToken();
      const tokenHash = hashToken(token);
      const tokenPrefix = token.slice(0, TOKEN_PREFIX_LENGTH);

      const [created] = await db
        .insert(externalClients)
        .values({
          name,
          tokenHash,
          tokenPrefix,
          allowedSkills: allowed,
          status: "active",
        })
        .returning();

      if (!created) {
        reply.code(500).send({ error: "internal_error" });
        return;
      }

      reply.code(201).send({
        id: created.id,
        name: created.name,
        token_prefix: created.tokenPrefix,
        allowed_skills: created.allowedSkills,
        status: created.status,
        // 明文只返回一次
        token,
        warning: "请立即复制，关闭后无法再看",
      });
    },
  );

  scope.patch<{ Params: { id: string }; Body: UpdateClientBody }>(
    "/external-clients/:id",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          additionalProperties: false,
          properties: { id: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object",
          required: ["status"],
          additionalProperties: false,
          properties: {
            status: { type: "string", enum: ["active", DISABLED] },
          },
        },
      },
    },
    async (request, reply) => {
      const [existing] = await db
        .select({ id: externalClients.id })
        .from(externalClients)
        .where(eq(externalClients.id, request.params.id))
        .limit(1);

      if (!existing) {
        reply.code(404).send({ error: "client_not_found" });
        return;
      }

      const [updated] = await db
        .update(externalClients)
        .set({ status: request.body.status })
        .where(eq(externalClients.id, request.params.id))
        .returning();

      reply.send({
        id: updated!.id,
        name: updated!.name,
        token_prefix: updated!.tokenPrefix,
        allowed_skills: updated!.allowedSkills,
        status: updated!.status,
        last_used_at: updated!.lastUsedAt?.toISOString() ?? null,
      });
    },
  );

  scope.get<{ Querystring: { trace_id?: string } }>(
    "/external-calls",
    {
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            trace_id: { type: "string", maxLength: 128 },
          },
        },
      },
    },
    async (request) => {
      const traceId = request.query.trace_id?.trim();
      const baseQuery = db
        .select({
          id: externalCalls.id,
          clientId: externalCalls.clientId,
          agentId: externalCalls.agentId,
          skill: externalCalls.skill,
          result: externalCalls.result,
          rejectReason: externalCalls.rejectReason,
          durationMs: externalCalls.durationMs,
          traceId: externalCalls.traceId,
          createdAt: externalCalls.createdAt,
          clientName: externalClients.name,
          clientPrefix: externalClients.tokenPrefix,
        })
        .from(externalCalls)
        .leftJoin(externalClients, eq(externalClients.id, externalCalls.clientId))
        .orderBy(desc(externalCalls.createdAt))
        .limit(50);

      const rows = traceId
        ? await db
            .select({
              id: externalCalls.id,
              clientId: externalCalls.clientId,
              agentId: externalCalls.agentId,
              skill: externalCalls.skill,
              result: externalCalls.result,
              rejectReason: externalCalls.rejectReason,
              durationMs: externalCalls.durationMs,
              traceId: externalCalls.traceId,
              createdAt: externalCalls.createdAt,
              clientName: externalClients.name,
              clientPrefix: externalClients.tokenPrefix,
            })
            .from(externalCalls)
            .leftJoin(externalClients, eq(externalClients.id, externalCalls.clientId))
            .where(eq(externalCalls.traceId, traceId))
            .orderBy(desc(externalCalls.createdAt))
            .limit(50)
        : await baseQuery;

      return {
        calls: rows.map((row) => ({
          id: row.id,
          created_at: row.createdAt.toISOString(),
          client_id: row.clientId,
          client_name: row.clientName,
          client_prefix: row.clientPrefix,
          agent_id: row.agentId,
          skill: row.skill,
          result: row.result,
          reject_reason: row.rejectReason,
          duration_ms: row.durationMs,
          trace_id: row.traceId,
        })),
        trace_id: traceId ?? null,
      };
    },
  );
}
