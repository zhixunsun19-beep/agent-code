/**
 * C38g：pnpm demo:pilot-harden 在假模型 / inject 下跑通。
 */
import { agents, externalCalls, genericMerchants } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { runDemoPilotHarden } from "../../../scripts/demo-pilot-harden";
import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";
import { makeC33Env } from "./c33-helpers";

const env = makeC33Env("demo-p24g");
let demoAgentId: string | null = null;
afterAll(async () => {
  if (demoAgentId) {
    const [row] = await env.db.select({ gid: agents.genericMerchantId }).from(agents).where(eq(agents.id, demoAgentId));
    await env.db.delete(externalCalls).where(eq(externalCalls.agentId, demoAgentId));
    await env.db.delete(agents).where(eq(agents.id, demoAgentId));
    if (row?.gid) await env.db.delete(genericMerchants).where(eq(genericMerchants.id, row.gid));
  }
  await env.cleanup();
});

describe("C38g：demo:pilot-harden", () => {
  it("改楼层 → 审店 → 演示链可点 → 实店无瞎链 → 脏核验拒绝", async () => {
    const cred = await env.createClient(["ask"]);
    const app = buildApp({
      logger: false,
      db: env.db,
      chatModel: env.fake,
      adminToken: "test-admin-token-demo-p24g",
      apiBaseUrl: "http://localhost:4000",
      externalRateLimiter: createRateLimiter({ limit: 2000 }),
      messageRateLimiter: createRateLimiter({ limit: 2000 }),
      messageIpRateLimiter: createRateLimiter({ limit: 2000 }),
      externalNow: () => beijingWallToUtc("2026-10-08", "14:00"),
      personalClientToken: cred.token,
    });
    try {
      const result = await runDemoPilotHarden({
        apiBase: "http://localhost:4000",
        adminToken: "test-admin-token-demo-p24g",
        shopName: "岚山加固茶饮店",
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
      demoAgentId = result.agentId;
      expect(result.pendingReply).toContain("没找到这家店");
      expect(result.rejectReasonSeen).toContain("简介太短");
      expect(result.floorReply).toMatch(/4 楼|4楼/);
      expect(result.afterApproveReply).toContain("22:00");
      expect(result.buyHasVerifiedUrl).toBe(true);
      expect(result.demoClothingHasUrl).toBe(true);
      expect(result.demoJewelryHasUrl).toBe(true);
      expect(result.coachBuyHasInventedUrl).toBe(false);
      expect(result.forgeVerifiedStatus).toBe(400);
      expect(result.dirtyHttpStatus).toBe(400);
      expect(result.offAllowlistStatus).toBe(400);
    } finally {
      await app.close();
    }
  });
});
