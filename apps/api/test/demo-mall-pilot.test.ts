/**
 * C37g：pnpm demo:mall-pilot 在假模型 / inject 下跑通。
 */
import { agents, externalCalls, genericMerchants } from "@agent-code/db";
import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { runDemoMallPilot } from "../../../scripts/demo-mall-pilot";
import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";
import { makeC33Env } from "./c33-helpers";

const env = makeC33Env("demo-p23");
const demoIds: string[] = [];
afterAll(async () => {
  if (demoIds.length) {
    const rows = await env.db
      .select({ gid: agents.genericMerchantId })
      .from(agents)
      .where(inArray(agents.id, demoIds));
    const gids = rows.map((r) => r.gid).filter((id): id is string => Boolean(id));
    await env.db.delete(externalCalls).where(inArray(externalCalls.agentId, demoIds));
    await env.db.delete(agents).where(inArray(agents.id, demoIds));
    if (gids.length) await env.db.delete(genericMerchants).where(inArray(genericMerchants.id, gids));
  }
  await env.cleanup();
});

describe("C37g：demo:mall-pilot", () => {
  it("待审看不见 → 通过后能问到 → 未核验不可点 → 他店口令拒", async () => {
    const cred = await env.createClient(["ask"]);
    const app = buildApp({
      logger: false,
      db: env.db,
      chatModel: env.fake,
      adminToken: "test-admin-token-demo-p23",
      apiBaseUrl: "http://localhost:4000",
      externalRateLimiter: createRateLimiter({ limit: 2000 }),
      messageRateLimiter: createRateLimiter({ limit: 2000 }),
      messageIpRateLimiter: createRateLimiter({ limit: 2000 }),
      externalNow: () => beijingWallToUtc("2026-10-08", "14:00"),
      personalClientToken: cred.token,
    });
    try {
      const result = await runDemoMallPilot({
        apiBase: "http://localhost:4000",
        adminToken: "test-admin-token-demo-p23",
        shopName: "岚山茶饮店",
        log: () => undefined,
        fetchImpl: async (input, init) => {
          const url = typeof input === "string" ? input : input.toString();
          const injected = await app.inject({
            method: (init?.method as "GET" | "POST" | "PATCH" | undefined) ?? "GET",
            url: url.replace(/^https?:\/\/[^/]+/, ""),
            headers: init?.headers as Record<string, string> | undefined,
            payload: init?.body ? JSON.parse(String(init.body)) : undefined,
          });
          return new Response(injected.body, {
            status: injected.statusCode,
            headers: { "content-type": "application/json" },
          });
        },
      });
      demoIds.push(result.agentId, result.otherAgentId);
      expect(result.pendingReply).toContain("没找到这家店");
      expect(result.afterApproveReply).toContain("22:00");
      expect(result.buyReply).toMatch(/不办理/);
      expect(result.unverifiedHasUrl).toBe(false);
      expect(result.stealStatus).toBe(403);
    } finally {
      await app.close();
    }
  });
});
