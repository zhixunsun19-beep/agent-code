/**
 * 至洵个人 Agent 的 HTTP 入口（C22a）。
 * 听需求、查商场、排时间、出方案全部复用 planner（经 assistant 路由注册器），不复制一份。
 * 调商家只走公开接口和自己的凭证。
 */

import path from "node:path";

import { externalClients, type Db } from "@agent-code/db";
import type { ChatModel } from "@agent-code/agent-core";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { registerAssistantPlanRoutes } from "../assistant/plan-routes";
import { registerAssistantRoutes } from "../assistant/routes";
import { resolveExternalClient } from "../external-auth";
import {
  deleteCompanion,
  deleteMemory,
  loadProfile,
  preparePersonalTurn,
  saveProfile,
} from "./profile";
import { PERSONAL_AGENT_DEFAULT_NAME, PERSONAL_TOKEN_MISSING_HINT, readPersonalToken } from "./token";

export type PersonalRoutesOptions = {
  chatModel: ChatModel;
  apiBaseUrl: string;
  db: Db;
  /** 商家确认页仍在商场 web（默认 3000） */
  webBaseUrl?: string;
  /** 个人 Agent 自己的页面根（默认 3002） */
  personalWebBaseUrl?: string;
  repoRoot?: string;
  fetchImpl?: typeof fetch;
  clientTokenOverride?: string | null;
  now?: () => Date;
  modelTimeoutMs?: number;
  merchantTimeoutMs?: number;
  totalTimeoutMs?: number;
};

function resolveRepoRoot(explicit?: string): string {
  if (explicit) return explicit;
  return path.resolve(process.cwd(), "../..");
}

export function registerPersonalRoutes(app: FastifyInstance, options: PersonalRoutesOptions): void {
  const repoRoot = resolveRepoRoot(options.repoRoot);
  const personalWeb = (options.personalWebBaseUrl ?? "http://localhost:3002").replace(/\/$/, "");
  const readToken = () => readPersonalToken({ repoRoot, env: process.env });

  const shared = {
    chatModel: options.chatModel,
    apiBaseUrl: options.apiBaseUrl,
    db: options.db,
    webBaseUrl: options.webBaseUrl ?? "http://localhost:3000",
    repoRoot,
    fetchImpl: options.fetchImpl,
    clientTokenOverride: options.clientTokenOverride,
    now: options.now,
    routePrefix: "/api/personal",
    planPublicBase: `${personalWeb}/plan`,
    readToken,
    missingTokenMessage: PERSONAL_TOKEN_MISSING_HINT,
  };

  registerAssistantRoutes(app, {
    ...shared,
    modelTimeoutMs: options.modelTimeoutMs,
    merchantTimeoutMs: options.merchantTimeoutMs,
    totalTimeoutMs: options.totalTimeoutMs,
    augmentTurn: async (input) => {
      const token = options.clientTokenOverride ?? readToken().token;
      if (!token) return null;
      const auth = await resolveExternalClient(options.db, `Bearer ${token}`);
      if (!auth.ok) return null;
      return preparePersonalTurn(options.db, auth.client.id, input);
    },
  });
  registerAssistantPlanRoutes(app, shared);

  app.get("/api/personal/identity", async () => {
    const resolved = options.clientTokenOverride
      ? { token: options.clientTokenOverride, hint: null as string | null }
      : readToken();
    if (!resolved.token) {
      return {
        name: PERSONAL_AGENT_DEFAULT_NAME,
        token_ready: false,
        hint: resolved.hint,
      };
    }
    const auth = await resolveExternalClient(options.db, `Bearer ${resolved.token}`);
    if (!auth.ok) {
      return {
        name: PERSONAL_AGENT_DEFAULT_NAME,
        token_ready: false,
        hint: "凭证无效或已停用",
      };
    }
    return { name: auth.client.name, token_ready: true, hint: null };
  });

  app.post<{ Body: { name?: string } }>(
    "/api/personal/identity",
    {
      schema: {
        body: {
          type: "object",
          required: ["name"],
          additionalProperties: false,
          properties: {
            name: { type: "string", minLength: 1, maxLength: 40 },
          },
        },
      },
    },
    async (request, reply) => {
      const token = options.clientTokenOverride ?? readToken().token;
      if (!token) {
        reply.code(503).send({
          error: "assistant_token_missing",
          message: PERSONAL_TOKEN_MISSING_HINT,
        });
        return;
      }
      const auth = await resolveExternalClient(options.db, `Bearer ${token}`);
      if (!auth.ok) {
        reply.code(401).send({ error: "unauthorized" });
        return;
      }
      const name = String(request.body.name ?? "").trim();
      await options.db
        .update(externalClients)
        .set({ name })
        .where(eq(externalClients.id, auth.client.id));
      reply.send({ name });
    },
  );

  async function requireClient(reply: { code: (status: number) => { send: (body: unknown) => void } }) {
    const token = options.clientTokenOverride ?? readToken().token;
    if (!token) {
      reply.code(503).send({
        error: "assistant_token_missing",
        message: PERSONAL_TOKEN_MISSING_HINT,
      });
      return null;
    }
    const auth = await resolveExternalClient(options.db, `Bearer ${token}`);
    if (!auth.ok) {
      reply.code(401).send({ error: "unauthorized" });
      return null;
    }
    return auth.client;
  }

  app.get("/api/personal/profile", async (_request, reply) => {
    const client = await requireClient(reply);
    if (!client) return;
    reply.send(await loadProfile(options.db, client.id));
  });

  app.put<{
    Body: {
      display_name?: string | null;
      phone?: string | null;
      dietary?: string | null;
      taste?: string | null;
      default_budget_yuan?: number | null;
      onboarded?: boolean;
      companions?: Array<{ label?: string | null; dietary?: string | null }>;
    };
  }>(
    "/api/personal/profile",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            display_name: { type: ["string", "null"], maxLength: 40 },
            phone: { type: ["string", "null"], maxLength: 20 },
            dietary: { type: ["string", "null"], maxLength: 200 },
            taste: { type: ["string", "null"], maxLength: 200 },
            default_budget_yuan: { type: ["integer", "null"], minimum: 0, maximum: 1000000 },
            onboarded: { type: "boolean" },
            companions: {
              type: "array",
              maxItems: 10,
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
                  label: { type: ["string", "null"], maxLength: 40 },
                  dietary: { type: ["string", "null"], maxLength: 200 },
                },
              },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const client = await requireClient(reply);
      if (!client) return;
      const saved = await saveProfile(options.db, client.id, request.body);
      reply.send(saved);
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/personal/memories/:id",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
      },
    },
    async (request, reply) => {
      const client = await requireClient(reply);
      if (!client) return;
      const ok = await deleteMemory(options.db, client.id, request.params.id);
      if (!ok) {
        reply.code(404).send({ error: "memory_not_found" });
        return;
      }
      reply.send({ ok: true });
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/personal/companions/:id",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", format: "uuid" } },
        },
      },
    },
    async (request, reply) => {
      const client = await requireClient(reply);
      if (!client) return;
      const ok = await deleteCompanion(options.db, client.id, request.params.id);
      if (!ok) {
        reply.code(404).send({ error: "companion_not_found" });
        return;
      }
      reply.send({ ok: true });
    },
  );
}
