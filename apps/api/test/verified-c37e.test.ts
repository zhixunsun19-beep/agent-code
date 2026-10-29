/**
 * C37e：未核验外链不可点；店主不能自己 verified=true；运营可核验。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { agents, createDb, genericMerchants } from "@agent-code/db";
import { inArray } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { clickableEntryUrl, validateMobileEntries } from "../src/mobile-entries";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN = "test-admin-c37e";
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

const ENTRY = {
  platform: "wechat_mp" as const,
  label: "店铺外链",
  search_hint: "核验店",
  url: "https://mp.weixin.qq.com/s/c37e-shop",
};

describe("C37e：外链核验", () => {
  it("店主不能自行标记 verified=true", () => {
    const blocked = validateMobileEntries([{ ...ENTRY, verified: true }]);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error).toContain("店主不能自行标记外链已核验");
    const allowed = validateMobileEntries([{ ...ENTRY, verified: true }], { allowVerified: true });
    expect(allowed.ok).toBe(true);
    if (allowed.ok) expect(clickableEntryUrl(allowed.entries[0]!)).toBe(ENTRY.url);
    expect(clickableEntryUrl({ ...ENTRY, verified: false })).toBeNull();
  });

  it("店主 PATCH verified=true → 400；运营核验后顾客可点", async () => {
    const createdRes = await app.inject({
      method: "POST",
      url: "/api/admin/mall/shop-onboard",
      headers: ops,
      payload: {
        name: "C37e核验茶饮",
        category: "茶饮",
        floor: 2,
        opening_hours: "10:00-22:00",
        description: "核验",
        faq: [],
        miniapp_url: ENTRY.url,
        mobile_entries: [{ ...ENTRY, verified: false }],
      },
    });
    expect(createdRes.statusCode).toBe(201);
    const { agent_id, shop_token } = createdRes.json() as { agent_id: string; shop_token: string };
    created.push(agent_id);
    const shop = { authorization: `Bearer ${shop_token}` };

    const forge = await app.inject({
      method: "PATCH",
      url: `/api/admin/mall/shop-onboard/${agent_id}`,
      headers: shop,
      payload: { mobile_entries: [{ ...ENTRY, verified: true }] },
    });
    expect(forge.statusCode).toBe(400);

    await app.inject({
      method: "POST",
      url: `/api/admin/mall/shop-onboard/${agent_id}/submit`,
      headers: shop,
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
      payload: { name: "c37e-client" },
    });
    const token = (client.json() as { token: string }).token;
    const before = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT}/message:send`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        message: { role: "ROLE_USER", parts: [{ text: "C37e核验茶饮小程序链接发我" }] },
      },
    });
    expect(before.statusCode).toBe(200);
    expect(JSON.stringify(before.json())).not.toContain(ENTRY.url);

    const verify = await app.inject({
      method: "PATCH",
      url: `/api/admin/mall/shop-onboard/${agent_id}`,
      headers: ops,
      payload: { mobile_entries: [{ ...ENTRY, verified: true }] },
    });
    expect(verify.statusCode).toBe(200);

    const after = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT}/message:send`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        message: { role: "ROLE_USER", parts: [{ text: "C37e核验茶饮小程序链接发我" }] },
      },
    });
    expect(JSON.stringify(after.json())).toContain(ENTRY.url);
  });
});
