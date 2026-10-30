/**
 * C33f：pnpm demo:shop-onboard 在假模型 / inject 下跑通。
 */
import { agents, externalCalls, genericMerchants } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { runDemoShopOnboard } from "../../../scripts/demo-shop-onboard";
import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";
import { makeC33Env } from "./c33-helpers";

const env = makeC33Env("demo-p19");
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

describe("C33f：demo:shop-onboard", () => {
  it("建店 → 未上架问不到 → 上架后问到 → 外送有答 / 会员卡没提到 → 对比 → 帮我买被拒 → 下架问不到", async () => {
    const cred = await env.createClient(["ask"]);
    const app = buildApp({
      logger: false,
      db: env.db,
      chatModel: env.fake,
      adminToken: "test-admin-token-demo-p19",
      apiBaseUrl: "http://localhost:4000",
      externalRateLimiter: createRateLimiter({ limit: 2000 }),
      messageRateLimiter: createRateLimiter({ limit: 2000 }),
      messageIpRateLimiter: createRateLimiter({ limit: 2000 }),
      externalNow: () => beijingWallToUtc("2026-10-08", "14:00"),
      personalClientToken: cred.token,
    });
    try {
      const result = await runDemoShopOnboard({
        apiBase: "http://localhost:4000",
        adminToken: "test-admin-token-demo-p19",
        shopName: "演示茶饮店",
        log: () => undefined,
        fetchImpl: async (input, init) => {
          const url = typeof input === "string" ? input : input.toString();
          const injected = await app.inject({
            method: (init?.method as "GET" | "POST" | undefined) ?? "GET",
            url: url.replace(/^https?:\/\/[^/]+/, ""),
            headers: init?.headers as Record<string, string> | undefined,
            payload: init?.body ? JSON.parse(String(init.body)) : undefined,
          });
          return new Response(injected.body, { status: injected.statusCode, headers: { "content-type": "application/json" } });
        },
      });
      demoAgentId = result.agentId;
      expect(result.beforePublishReply).toContain("没找到这家店");
      expect(result.hoursReply).toContain("22:00");
      expect(result.deliveryAnswer).toBe("不外送");
      expect(result.memberAnswer).toBe("店家没提到");
      expect(result.compareShopNames).toEqual(expect.arrayContaining(["演示茶饮店", "演示·示例服装"]));
      expect(result.buyReply).toMatch(/不办理/);
      expect(result.buyReply).toContain("https://mp.weixin.qq.com/s/demo-tea");
      expect(result.afterUnpublishReply).toContain("没找到这家店");
    } finally {
      await app.close();
    }
  });
});
