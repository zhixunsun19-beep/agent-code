/**
 * C38a：运营单改 / 批量改楼层；导入只动本商场楼层字段；可回滚到未核。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { agents, createDb, genericMerchants } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { FLOOR_UNVERIFIED_FALLBACK } from "../src/admin-mall-import";
import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { beichengAgentId } from "../../../database/seeds/beicheng-merchants";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN = "test-admin-c38a";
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
const COACH_ID = beichengAgentId(6);
afterAll(async () => {
  await app.inject({
    method: "PATCH",
    url: `/api/admin/mall/merchants/${COACH_ID}`,
    headers: ops,
    payload: { floor: null, unit_number: `${FLOOR_UNVERIFIED_FALLBACK} · 外立面/沿街品牌矩阵` },
  });
  await db.$client.end();
  await app.close();
});

describe("C38a：运营改楼层", () => {
  it("单改未核店楼层后，点名能答出新楼层", async () => {
    const patch = await app.inject({
      method: "PATCH",
      url: `/api/admin/mall/merchants/${COACH_ID}`,
      headers: ops,
      payload: { floor: 2, unit_number: "运营核验·演示2F（可回滚）" },
    });
    expect(patch.statusCode).toBe(200);
    const client = await app.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: ops,
      payload: { name: "c38a-client" },
    });
    const token = (client.json() as { token: string }).token;
    const ask = await app.inject({
      method: "POST",
      url: "/api/agents/c2000000-0000-4000-8000-000000000099/message:send",
      headers: { authorization: `Bearer ${token}` },
      payload: { message: { role: "ROLE_USER", parts: [{ text: "COACH旗舰店在几楼" }] } },
    });
    expect(ask.statusCode).toBe(200);
    const reply = JSON.stringify(ask.json());
    expect(reply).toMatch(/2 楼|2楼/);
    expect(reply).toContain("COACH");
  });

  it("批量 floors：预览后只改楼层；回滚到未核不改简介", async () => {
    const [before] = await db
      .select({ description: genericMerchants.description, tags: agents.tags })
      .from(genericMerchants)
      .innerJoin(agents, eq(agents.genericMerchantId, genericMerchants.id))
      .where(eq(agents.id, COACH_ID));
    const preview = await app.inject({
      method: "POST",
      url: "/api/admin/mall/generic-merchants/import/preview",
      headers: ops,
      payload: {
        mode: "floors",
        text: "店名\t楼层\t铺位\nCOACH（旗舰店）\t未核\t未核 · 来源：Phase23 清单 · 回滚测",
      },
    });
    expect(preview.statusCode).toBe(200);
    const previewBody = preview.json() as { summary: { update: number; new: number }; rows: Array<{ status: string }> };
    expect(previewBody.summary.new).toBe(0);
    expect(previewBody.summary.update).toBe(1);
    expect(previewBody.rows[0]?.status).toBe("update");

    const confirm = await app.inject({
      method: "POST",
      url: "/api/admin/mall/generic-merchants/import/confirm",
      headers: ops,
      payload: {
        mode: "floors",
        text: "店名\t楼层\t铺位\nCOACH（旗舰店）\t未核\t未核 · 来源：Phase23 清单 · 回滚测",
      },
    });
    expect(confirm.statusCode).toBe(201);
    const [after] = await db
      .select({
        floor: agents.floor,
        unit: agents.unitNumber,
        description: genericMerchants.description,
        tags: agents.tags,
      })
      .from(genericMerchants)
      .innerJoin(agents, eq(agents.genericMerchantId, genericMerchants.id))
      .where(eq(agents.id, COACH_ID));
    expect(after?.floor).toBeNull();
    expect(after?.unit).toContain("未核");
    expect(after?.description).toBe(before?.description);
    expect(after?.tags).toEqual(before?.tags);
  });

  it("floors 模式找不到店 → 预览标错，不新建", async () => {
    const preview = await app.inject({
      method: "POST",
      url: "/api/admin/mall/generic-merchants/import/preview",
      headers: ops,
      payload: {
        mode: "floors",
        text: "店名\t楼层\nC38a不存在的店\t3",
      },
    });
    const body = preview.json() as { rows: Array<{ status: string; errors: string[] }>; summary: { new: number } };
    expect(body.summary.new).toBe(0);
    expect(body.rows[0]?.status).toBe("error");
    expect(body.rows[0]?.errors).toContain("shop_not_in_mall");
  });
});
