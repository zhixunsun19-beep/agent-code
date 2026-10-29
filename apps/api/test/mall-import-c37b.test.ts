/**
 * C37b：CSV 导入按 mall 过滤；upsert 只覆盖本商场 generic；别的商场同名店互不影响。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { agents, createDb, genericMerchants } from "@agent-code/db";
import { and, eq, inArray, like } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { classifyRows, normalizeShopName } from "../src/admin-mall-import";
import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c37b";
const ACTIVE_MALL = "a2000000-0000-4000-8000-000000000001";
const ARCHIVE_MALL = "a2000000-0000-4000-8000-00000000ae01";
const PREFIX = "C37b导入";
const auth = { authorization: `Bearer ${ADMIN_TOKEN}` };

const db = createDb(databaseUrl);
const app = buildApp({
  logger: false,
  db,
  chatModel: createFakeChatModel(),
  adminToken: ADMIN_TOKEN,
  apiBaseUrl: "http://localhost:4000",
  externalRateLimiter: createRateLimiter({ limit: 2000 }),
});

async function cleanup() {
  const rows = await db
    .select({ id: genericMerchants.id })
    .from(genericMerchants)
    .where(like(genericMerchants.name, `${PREFIX}%`));
  const ids = rows.map((r) => r.id);
  if (ids.length > 0) {
    await db.delete(agents).where(inArray(agents.genericMerchantId, ids));
    await db.delete(genericMerchants).where(inArray(genericMerchants.id, ids));
  }
}

beforeAll(cleanup);
afterAll(async () => {
  await cleanup();
  await db.$client.end();
  await app.close();
});

describe("C37b：按商场过滤 + upsert", () => {
  it("classifyRows：upsert 把本商场已有 generic 标成 update，insert 仍是 exists", () => {
    const existing = {
      byName: new Map([[normalizeShopName("示例服装"), "generic" as const]]),
      genericByName: new Map([
        [normalizeShopName("示例服装"), { genericId: "g", agentId: "a" }],
      ]),
    };
    const insert = classifyRows([{ name: "示例服装", description: "改" }], existing);
    expect(insert[0]?.status).toBe("exists");
    const upsert = classifyRows([{ name: "示例服装", description: "改" }], existing, { upsert: true });
    expect(upsert[0]?.status).toBe("update");
  });

  it("upsert 覆盖本商场店；按 mall_id 过滤，归档商场的同名店不动", async () => {
    const create = await app.inject({
      method: "POST",
      url: "/api/admin/mall/generic-merchants/import/confirm",
      headers: auth,
      payload: {
        mall_id: ACTIVE_MALL,
        text: `店名\t楼层\t标签\t简介\t外链\n${PREFIX}甲\t2\t服装\t初版简介\t`,
      },
    });
    expect(create.statusCode).toBe(201);

    const other = await app.inject({
      method: "POST",
      url: "/api/admin/mall/generic-merchants/import/confirm",
      headers: auth,
      payload: {
        mall_id: ARCHIVE_MALL,
        text: `店名\t楼层\t标签\t简介\t外链\n${PREFIX}甲\t9\t服装\t归档里的简介\t`,
      },
    });
    expect(other.statusCode).toBe(201);

    const upsert = await app.inject({
      method: "POST",
      url: "/api/admin/mall/generic-merchants/import/confirm",
      headers: auth,
      payload: {
        mall_id: ACTIVE_MALL,
        mode: "upsert",
        text: `店名\t楼层\t标签\t简介\t外链\n${PREFIX}甲\t3\t服装\t覆盖后的简介\t`,
      },
    });
    expect(upsert.statusCode).toBe(201);
    const body = upsert.json() as { summary: { created: number; updated: number } };
    expect(body.summary.updated).toBe(1);
    expect(body.summary.created).toBe(0);

    const [activeShop] = await db
      .select({
        description: genericMerchants.description,
        floor: agents.floor,
        mallId: agents.mallId,
      })
      .from(genericMerchants)
      .innerJoin(agents, eq(agents.genericMerchantId, genericMerchants.id))
      .where(and(eq(genericMerchants.name, `${PREFIX}甲`), eq(agents.mallId, ACTIVE_MALL)));
    expect(activeShop?.description).toBe("覆盖后的简介");
    expect(activeShop?.floor).toBe(3);

    const [archiveShop] = await db
      .select({
        description: genericMerchants.description,
        floor: agents.floor,
      })
      .from(genericMerchants)
      .innerJoin(agents, eq(agents.genericMerchantId, genericMerchants.id))
      .where(and(eq(genericMerchants.name, `${PREFIX}甲`), eq(agents.mallId, ARCHIVE_MALL)));
    expect(archiveShop?.description).toBe("归档里的简介");
    expect(archiveShop?.floor).toBe(9);
  });

  it("导出启用商场 CSV 不含华新川菜", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/admin/mall/generic-merchants/export.csv?mall_id=${ACTIVE_MALL}`,
      headers: auth,
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain("华新川菜");
    expect(res.body).toContain("示例服装");
    expect(res.body).toContain("优衣库");
  });
});
