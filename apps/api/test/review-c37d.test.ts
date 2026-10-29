/**
 * C37d：draft → pending → published / rejected。未通过店发现不可见。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { agents, createDb, genericMerchants } from "@agent-code/db";
import { eq, inArray } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN = "test-admin-c37d";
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

describe("C37d：审核上架", () => {
  it("店主提交待审不可发现；运营通过后可发现；驳回后再提", async () => {
    const createdRes = await app.inject({
      method: "POST",
      url: "/api/admin/mall/shop-onboard",
      headers: ops,
      payload: {
        name: "C37d待审茶饮",
        category: "茶饮",
        floor: 2,
        opening_hours: "10:00-22:00",
        description: "待审",
        faq: [],
        miniapp_url: null,
      },
    });
    expect(createdRes.statusCode).toBe(201);
    const { agent_id, shop_token } = createdRes.json() as { agent_id: string; shop_token: string };
    created.push(agent_id);
    const shop = { authorization: `Bearer ${shop_token}` };

    const submit = await app.inject({
      method: "POST",
      url: `/api/admin/mall/shop-onboard/${agent_id}/submit`,
      headers: shop,
    });
    expect(submit.statusCode).toBe(200);
    expect((submit.json() as { shop: { review_status: string; is_published: boolean } }).shop.review_status).toBe(
      "pending",
    );

    const client = await app.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: ops,
      payload: { name: `c37d-${Date.now()}`, allowedSkills: ["search_merchants", "ask"] },
    });
    const token = (client.json() as { token: string }).token;
    const search = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT}/skills/search_merchants`,
      headers: { authorization: `Bearer ${token}` },
      payload: { keyword: "C37d待审" },
    });
    const names = (search.json() as { merchants: Array<{ name: string }> }).merchants.map((m) => m.name);
    expect(names).not.toContain("C37d待审茶饮");

    const pending = await app.inject({ method: "GET", url: "/api/admin/mall/reviews/pending", headers: ops });
    expect(
      (pending.json() as { shops: Array<{ name: string }> }).shops.some((s) => s.name === "C37d待审茶饮"),
    ).toBe(true);

    const reject = await app.inject({
      method: "POST",
      url: `/api/admin/mall/generic-merchants/${agent_id}/reject`,
      headers: ops,
      payload: { reason: "简介太短" },
    });
    expect((reject.json() as { shop: { review_status: string } }).shop.review_status).toBe("rejected");

    await app.inject({
      method: "PATCH",
      url: `/api/admin/mall/shop-onboard/${agent_id}`,
      headers: shop,
      payload: { description: "补全后的简介，只做连接。" },
    });
    await app.inject({
      method: "POST",
      url: `/api/admin/mall/shop-onboard/${agent_id}/submit`,
      headers: shop,
    });
    const approve = await app.inject({
      method: "POST",
      url: `/api/admin/mall/generic-merchants/${agent_id}/approve`,
      headers: ops,
    });
    expect(approve.statusCode).toBe(200);
    expect((approve.json() as { shop: { review_status: string; is_published: boolean } }).shop).toMatchObject({
      review_status: "published",
      is_published: true,
    });

    const search2 = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT}/skills/search_merchants`,
      headers: { authorization: `Bearer ${token}` },
      payload: { keyword: "C37d待审" },
    });
    expect((search2.json() as { merchants: Array<{ name: string }> }).merchants.some((m) => m.name === "C37d待审茶饮")).toBe(
      true,
    );
  });

  it("运营不能跳过待审直接 approve；驳回须带 reason", async () => {
    const createdRes = await app.inject({
      method: "POST",
      url: "/api/admin/mall/shop-onboard",
      headers: ops,
      payload: {
        name: "C37d草稿茶饮",
        category: "茶饮",
        floor: 2,
        opening_hours: "10:00-22:00",
        description: "草稿",
        faq: [],
        miniapp_url: null,
      },
    });
    const { agent_id } = createdRes.json() as { agent_id: string };
    created.push(agent_id);
    const tooSoon = await app.inject({
      method: "POST",
      url: `/api/admin/mall/generic-merchants/${agent_id}/approve`,
      headers: ops,
    });
    expect(tooSoon.statusCode).toBe(409);
    expect((tooSoon.json() as { error: string }).error).toBe("not_pending");

    const skipPublish = await app.inject({
      method: "POST",
      url: `/api/admin/mall/generic-merchants/${agent_id}/publish`,
      headers: ops,
    });
    expect(skipPublish.statusCode).toBe(409);
    expect((skipPublish.json() as { error: string }).error).toBe("not_pending");

    await app.inject({
      method: "POST",
      url: `/api/admin/mall/shop-onboard/${agent_id}/submit`,
      headers: ops,
    });
    const emptyReject = await app.inject({
      method: "POST",
      url: `/api/admin/mall/generic-merchants/${agent_id}/reject`,
      headers: ops,
      payload: {},
    });
    expect(emptyReject.statusCode).toBe(400);
    expect((emptyReject.json() as { error: string }).error).toBe("rejection_reason_required");
  });

  it("仅 is_published、review_status 不是 published 时发现不可见；pending 后 publish 才可上架", async () => {
    const createdRes = await app.inject({
      method: "POST",
      url: "/api/admin/mall/shop-onboard",
      headers: ops,
      payload: {
        name: "C37d假上架茶饮",
        category: "茶饮",
        floor: 2,
        opening_hours: "10:00-22:00",
        description: "假上架",
        faq: [],
        miniapp_url: null,
      },
    });
    const { agent_id } = createdRes.json() as { agent_id: string };
    created.push(agent_id);
    const [row] = await db
      .select({ gid: agents.genericMerchantId })
      .from(agents)
      .where(eq(agents.id, agent_id))
      .limit(1);
    expect(row?.gid).toBeTruthy();
    await db
      .update(genericMerchants)
      .set({ isPublished: true })
      .where(eq(genericMerchants.id, row!.gid!));

    const client = await app.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: ops,
      payload: { name: `c37d-pub-${Date.now()}`, allowedSkills: ["search_merchants"] },
    });
    const token = (client.json() as { token: string }).token;
    const search = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT}/skills/search_merchants`,
      headers: { authorization: `Bearer ${token}` },
      payload: { keyword: "C37d假上架" },
    });
    expect(
      (search.json() as { merchants: Array<{ name: string }> }).merchants.some((m) => m.name === "C37d假上架茶饮"),
    ).toBe(false);

    const submit = await app.inject({
      method: "POST",
      url: `/api/admin/mall/shop-onboard/${agent_id}/submit`,
      headers: ops,
    });
    expect(submit.statusCode).toBe(200);
    const viaOldPublish = await app.inject({
      method: "POST",
      url: `/api/admin/mall/generic-merchants/${agent_id}/publish`,
      headers: ops,
    });
    expect(viaOldPublish.statusCode).toBe(200);
    expect((viaOldPublish.json() as { shop: { review_status: string; is_published: boolean } }).shop).toMatchObject({
      review_status: "published",
      is_published: true,
    });
    const search2 = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT}/skills/search_merchants`,
      headers: { authorization: `Bearer ${token}` },
      payload: { keyword: "C37d假上架" },
    });
    expect(
      (search2.json() as { merchants: Array<{ name: string }> }).merchants.some((m) => m.name === "C37d假上架茶饮"),
    ).toBe(true);
  });
});
