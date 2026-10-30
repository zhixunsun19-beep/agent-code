/**
 * C38f：pnpm demo:pilot-review 在假模型 / inject 下跑通。
 */
import { agents, externalCalls, genericMerchants } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { runDemoPilotReview } from "../../../scripts/demo-pilot-review";
import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";
import { makeC33Env } from "./c33-helpers";

const env = makeC33Env("demo-p24-review");
let demoAgentId: string | null = null;
afterAll(async () => {
  if (demoAgentId) {
    const [row] = await env.db.select({ gid: agents.genericMerchantId }).from(agents).where(eq(agents.id, demoAgentId));
    await env.db.delete(externalCalls).where(eq(externalCalls.agentId, demoAgentId));
    await env.db.delete(agents).where(eq(agents.id, demoAgentId));
    if (row?.gid) await env.db.delete(genericMerchants).where(inGid(row.gid));
  }
  await env.cleanup();
});

function inGid(gid: string) {
  return eq(genericMerchants.id, gid);
}

describe("C38f：demo:pilot-review", () => {
  it("待审看不见 → 驳回原因店主可见 → 再提通过后能问到 → 演示链可点", async () => {
    const cred = await env.createClient(["ask"]);
    const app = buildApp({
      logger: false,
      db: env.db,
      chatModel: env.fake,
      adminToken: "test-admin-token-demo-p24r",
      apiBaseUrl: "http://localhost:4000",
      externalRateLimiter: createRateLimiter({ limit: 2000 }),
      messageRateLimiter: createRateLimiter({ limit: 2000 }),
      messageIpRateLimiter: createRateLimiter({ limit: 2000 }),
      externalNow: () => beijingWallToUtc("2026-10-08", "14:00"),
      personalClientToken: cred.token,
    });
    try {
      const result = await runDemoPilotReview({
        apiBase: "http://localhost:4000",
        adminToken: "test-admin-token-demo-p24r",
        shopName: "雾岚审店茶饮",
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
      expect(result.stillHiddenAfterReject).toContain("没找到这家店");
      expect(result.afterApproveReply).toContain("22:00");
      expect(result.buyHasDemoUrl).toBe(true);
    } finally {
      await app.close();
    }
  });
});
