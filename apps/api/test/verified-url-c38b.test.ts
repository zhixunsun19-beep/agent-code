/**
 * C38b：运营粘贴补核 https 并勾核验 → 可点；只贴不勾不可点；店主不能 verified；脏链拒绝。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { agents, createDb, genericMerchants } from "@agent-code/db";
import { inArray } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { isAllowlistedMiniappUrl } from "../src/external-url";
import { MINIAPP_DOMAIN_ALLOWLIST } from "../src/shop-onboard-rules";
import { BEICHENG_SHOPS } from "../../../database/seeds/beicheng-merchants";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN = "test-admin-c38b";
const db = createDb(databaseUrl);
const app = buildApp({
  logger: false,
  db,
  chatModel: createFakeChatModel(),
  adminToken: ADMIN,
  apiBaseUrl: "http://localhost:4000",
  externalRateLimiter: createRateLimiter({ limit: 2000 }),
  messageRateLimiter: createRateLimiter({ limit: 2000 }),
});
const ops = { authorization: `Bearer ${ADMIN}` };
const created: string[] = [];
const APPLE = "https://www.apple.com.cn/retail/paradisewalkchongqing";
const MALL_AGENT = "c2000000-0000-4000-8000-000000000099";

afterAll(async () => {
  if (created.length) {
    const rows = await db
      .select({ gid: agents.genericMerchantId })
      .from(agents)
      .where(inArray(agents.id, created));
    const gids = rows.map((r) => r.gid).filter((id): id is string => Boolean(id));
    await db.delete(agents).where(inArray(agents.id, created));
    if (gids.length) await db.delete(genericMerchants).where(inArray(genericMerchants.id, gids));
  }
  await db.$client.end();
  await app.close();
});

describe("C38b：已核验 https", () => {
  it("补核表 6 条 URL 在白名单；种子恰好这 6 家 verified", () => {
    expect(isAllowlistedMiniappUrl(APPLE, MINIAPP_DOMAIN_ALLOWLIST)).toBe(true);
    expect(isAllowlistedMiniappUrl("https://www.muji.com.cn/cn/store/shoplist/500241", MINIAPP_DOMAIN_ALLOWLIST)).toBe(
      true,
    );
    expect(isAllowlistedMiniappUrl("http://www.apple.com.cn/retail/paradisewalkchongqing", MINIAPP_DOMAIN_ALLOWLIST)).toBe(
      false,
    );
    expect(isAllowlistedMiniappUrl("https://evil.test/x", MINIAPP_DOMAIN_ALLOWLIST)).toBe(false);
    const verified = BEICHENG_SHOPS.filter((shop) => shop.verifiedUrl);
    expect(verified).toHaveLength(6);
    expect(verified.map((shop) => shop.verifiedUrl).sort()).toEqual(
      [
        APPLE,
        "https://www.muji.com.cn/cn/store/shoplist/500241",
        "https://www.amap.com/place/B0FFFQZHFU",
        "https://www.harmay.com/zh/stores",
        "https://www.alexanderwang.com/sg-zh/stores/chongqingparadisewalk",
        "https://www.americanvintage-store.com/us/en/store?id=377",
      ].sort(),
    );
  });

  it("运营勾核验可点；只贴不勾不可点；店主不能 verified；http 拒绝", async () => {
    const createdRes = await app.inject({
      method: "POST",
      url: "/api/admin/mall/shop-onboard",
      headers: ops,
      payload: {
        name: "C38b核验数码",
        category: "数码",
        floor: 1,
        opening_hours: "10:00-22:00",
        description: "核验",
        faq: [],
        miniapp_url: APPLE,
        mobile_entries: [
          {
            platform: "app",
            label: "店铺外链",
            search_hint: "C38b核验数码",
            url: APPLE,
            verified: false,
          },
        ],
      },
    });
    expect(createdRes.statusCode).toBe(201);
    const { agent_id, shop_token } = createdRes.json() as { agent_id: string; shop_token: string };
    created.push(agent_id);
    await app.inject({
      method: "POST",
      url: `/api/admin/mall/shop-onboard/${agent_id}/submit`,
      headers: { authorization: `Bearer ${shop_token}` },
    });
    await app.inject({
      method: "POST",
      url: `/api/admin/mall/generic-merchants/${agent_id}/approve`,
      headers: ops,
    });

    const client = await app.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: ops,
      payload: { name: "c38b-client" },
    });
    const token = (client.json() as { token: string }).token;
    const ask = async () =>
      app.inject({
        method: "POST",
        url: `/api/agents/${MALL_AGENT}/message:send`,
        headers: { authorization: `Bearer ${token}` },
        payload: { message: { role: "ROLE_USER", parts: [{ text: "C38b核验数码小程序链接发我" }] } },
      });
    expect(JSON.stringify((await ask()).json())).not.toContain(APPLE);

    const pasteOnly = await app.inject({
      method: "PATCH",
      url: `/api/admin/mall/shop-onboard/${agent_id}`,
      headers: ops,
      payload: {
        mobile_entries: [
          { platform: "app", label: "店铺外链", search_hint: "C38b核验数码", url: APPLE, verified: false },
        ],
      },
    });
    expect(pasteOnly.statusCode).toBe(200);
    expect(JSON.stringify((await ask()).json())).not.toContain(APPLE);

    const verify = await app.inject({
      method: "PATCH",
      url: `/api/admin/mall/shop-onboard/${agent_id}`,
      headers: ops,
      payload: {
        mobile_entries: [
          { platform: "app", label: "店铺外链", search_hint: "C38b核验数码", url: APPLE, verified: true },
        ],
      },
    });
    expect(verify.statusCode).toBe(200);
    expect(JSON.stringify((await ask()).json())).toContain(APPLE);

    const forge = await app.inject({
      method: "PATCH",
      url: `/api/admin/mall/shop-onboard/${agent_id}`,
      headers: { authorization: `Bearer ${shop_token}` },
      payload: {
        mobile_entries: [
          { platform: "app", label: "店铺外链", search_hint: "C38b核验数码", url: APPLE, verified: true },
        ],
      },
    });
    expect(forge.statusCode).toBe(400);

    const dirty = await app.inject({
      method: "PATCH",
      url: `/api/admin/mall/shop-onboard/${agent_id}`,
      headers: ops,
      payload: {
        mobile_entries: [
          {
            platform: "app",
            label: "店铺外链",
            search_hint: "C38b核验数码",
            url: "http://www.apple.com.cn/retail/paradisewalkchongqing",
            verified: true,
          },
        ],
      },
    });
    expect(dirty.statusCode).toBe(400);
  });
});
