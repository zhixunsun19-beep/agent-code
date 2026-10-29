/**
 * C37c：店主口令只能改自家店；上架 403；盗用他店 id 拒绝；重置仅运营。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { agents, createDb, genericMerchants } from "@agent-code/db";
import { eq, inArray } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN = "test-admin-c37c";
const OPS = "test-ops-c37c";
const db = createDb(databaseUrl);
const app = buildApp({
  logger: false,
  db,
  chatModel: createFakeChatModel(),
  adminToken: ADMIN,
  mallOpsToken: OPS,
  apiBaseUrl: "http://localhost:4000",
});
const ops = { authorization: `Bearer ${OPS}` };
const created: string[] = [];

afterAll(async () => {
  if (created.length > 0) {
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

async function createShop(name: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/admin/mall/shop-onboard",
    headers: ops,
    payload: {
      name,
      category: "茶饮",
      floor: 2,
      opening_hours: "10:00-22:00",
      description: "C37c",
      faq: [],
      miniapp_url: null,
    },
  });
  expect(res.statusCode).toBe(201);
  const body = res.json() as { agent_id: string; shop_token: string };
  created.push(body.agent_id);
  return body;
}

describe("C37c：店主轻身份", () => {
  it("运营口令可建店并拿到 shop_token；店主只能改自己", async () => {
    const a = await createShop("C37c店A");
    const b = await createShop("C37c店B");
    const shopA = { authorization: `Bearer ${a.shop_token}` };

    const me = await app.inject({ method: "GET", url: "/api/admin/mall/shop/me", headers: shopA });
    expect(me.statusCode).toBe(200);
    expect((me.json() as { shop: { name: string } }).shop.name).toBe("C37c店A");

    const patchOwn = await app.inject({
      method: "PATCH",
      url: `/api/admin/mall/shop-onboard/${a.agent_id}`,
      headers: shopA,
      payload: { description: "只改A" },
    });
    expect(patchOwn.statusCode).toBe(200);

    const steal = await app.inject({
      method: "PATCH",
      url: `/api/admin/mall/shop-onboard/${b.agent_id}`,
      headers: shopA,
      payload: { description: "不该改B" },
    });
    expect(steal.statusCode).toBe(403);

    const pub = await app.inject({
      method: "POST",
      url: `/api/admin/mall/generic-merchants/${a.agent_id}/publish`,
      headers: shopA,
    });
    expect(pub.statusCode).toBe(403);
    expect((pub.json() as { error: string }).error).toBe("shop_cannot_publish");

    const resetByShop = await app.inject({
      method: "POST",
      url: `/api/admin/mall/generic-merchants/${a.agent_id}/shop-token`,
      headers: shopA,
    });
    expect(resetByShop.statusCode).toBe(401);

    const reset = await app.inject({
      method: "POST",
      url: `/api/admin/mall/generic-merchants/${a.agent_id}/shop-token`,
      headers: ops,
    });
    expect(reset.statusCode).toBe(200);
    const next = (reset.json() as { shop_token: string }).shop_token;
    expect(next).not.toBe(a.shop_token);
    const old = await app.inject({ method: "GET", url: "/api/admin/mall/shop/me", headers: shopA });
    expect(old.statusCode).toBe(401);
    const neu = await app.inject({
      method: "GET",
      url: "/api/admin/mall/shop/me",
      headers: { authorization: `Bearer ${next}` },
    });
    expect(neu.statusCode).toBe(200);
  });

  it("店主不能伪造 status / review_status 把自己上架", async () => {
    const a = await createShop("C37c状态伪造店");
    const shopA = { authorization: `Bearer ${a.shop_token}` };
    for (const payload of [
      { review_status: "published" },
      { is_published: true },
      { status: "published" },
      { status_reason: "自批" },
    ]) {
      const res = await app.inject({
        method: "PATCH",
        url: `/api/admin/mall/shop-onboard/${a.agent_id}`,
        headers: shopA,
        payload,
      });
      expect(res.statusCode).toBe(400);
      const fields = (res.json() as { fields: Record<string, string> }).fields;
      expect(Object.values(fields).some((msg) => msg.includes("不能改审核或上架状态"))).toBe(true);
    }
    const [row] = await db
      .select({ reviewStatus: genericMerchants.reviewStatus, published: genericMerchants.isPublished })
      .from(genericMerchants)
      .innerJoin(agents, eq(agents.genericMerchantId, genericMerchants.id))
      .where(eq(agents.id, a.agent_id));
    expect(row?.reviewStatus).toBe("draft");
    expect(row?.published).toBe(false);
  });

  it("店主口令进不了运营接口", async () => {
    const a = await createShop("C37c店C");
    const mall = await app.inject({
      method: "GET",
      url: "/api/admin/mall",
      headers: { authorization: `Bearer ${a.shop_token}` },
    });
    expect(mall.statusCode).toBe(401);
  });
});
