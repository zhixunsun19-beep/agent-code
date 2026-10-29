/**
 * C20a：商场数据、步行时间、示例日料扫码仍能解析。
 */
import path from "node:path";

import { config } from "dotenv";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  agentCodes,
  agents,
  createDb,
  malls,
  restaurants,
  type Db,
} from "@agent-code/db";

import { buildApp } from "../src/app";
import {
  DEFAULT_MALL_WALKING_CONFIG,
  walkingMinutesBetween,
} from "../src/mall-walking";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const SUSHI_RESTAURANT_ID = "a0000000-0000-4000-8000-000000000003";
const MALL_ID = "a2000000-0000-4000-8000-000000000001";
const SUSHI_CODE = "AC-S00001";

const db: Db = createDb(databaseUrl);
const app = buildApp({
  logger: false,
  db,
  adminToken: process.env.ADMIN_TOKEN ?? "ci-test-token-not-a-secret",
});

beforeAll(async () => {
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await db.$client.end();
});

describe("C20a 商场数据与步行时间", () => {
  it("种子有试点商场（重庆）与示例日料，且日料挂在商场下", async () => {
    const [mall] = await db.select().from(malls).where(eq(malls.id, MALL_ID)).limit(1);
    expect(mall?.name).toContain("试点商场（重庆）");
    expect(mall?.name).not.toContain("华新");
    expect(mall?.walkingConfig).toMatchObject(DEFAULT_MALL_WALKING_CONFIG);

    const [sushi] = await db
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, SUSHI_RESTAURANT_ID))
      .limit(1);
    expect(sushi?.name).toBe("示例日料");

    const sushiVenue = (
      await db.select().from(agents).where(eq(agents.restaurantId, SUSHI_RESTAURANT_ID))
    ).find((row) => row.kind === "venue");
    expect(sushiVenue?.mallId).toBe(MALL_ID);
    expect(sushiVenue?.floor).toBe(5);
    expect(sushiVenue?.tags).toContain("日料");
    expect(sushiVenue?.discoverableInMall).toBe(true);
  });

  it("步行时间：同层 / 跨两层 / 同一家店", () => {
    const cfg = DEFAULT_MALL_WALKING_CONFIG;
    expect(walkingMinutesBetween(3, 3, cfg)).toBe(3);
    expect(walkingMinutesBetween(3, 5, cfg)).toBe(3 + 2 * 2);
    expect(walkingMinutesBetween(5, 3, cfg)).toBe(7);
    expect(walkingMinutesBetween(3, 3, cfg, { sameMerchant: true })).toBe(0);
  });

  it("示例日料扫码仍能解析出门店", async () => {
    const [code] = await db
      .select()
      .from(agentCodes)
      .where(eq(agentCodes.codeId, SUSHI_CODE))
      .limit(1);
    expect(code?.status).toBe("active");

    const resolved = await app.inject({
      method: "GET",
      url: `/api/codes/${SUSHI_CODE}`,
    });
    expect(resolved.statusCode).toBe(200);
    const body = resolved.json() as { restaurant?: { name?: string } };
    expect(body.restaurant?.name).toBe("示例日料");
  });
});
