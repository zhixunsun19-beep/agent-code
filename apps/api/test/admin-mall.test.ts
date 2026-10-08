/**
 * C20d：后台商场 API（信息、入驻商家、可发现性 → search_merchants / get_mall_info）。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { agents, createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c20d";
const MALL_ID = "a2000000-0000-4000-8000-000000000001";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const SUSHI_AGENT_ID = "c0000000-0000-4000-8000-000000000098";

const db = createDb(databaseUrl);
const app = buildApp({
  logger: false,
  db,
  chatModel: createFakeChatModel(),
  adminToken: ADMIN_TOKEN,
  webBaseUrl: "http://localhost:3000",
  apiBaseUrl: "http://localhost:4000",
  externalRateLimiter: createRateLimiter({ limit: 2000 }),
});

const createdClientIds: string[] = [];

/** 测试改动后的商家字段，须还原 */
const sushiOriginal = {
  tags: ["日料", "安静"] as string[],
  discoverableInMall: true,
  mallId: MALL_ID as string | null,
  floor: 5 as number | null,
  unitNumber: "L5-12" as string | null,
};

afterAll(async () => {
  await db
    .update(agents)
    .set({
      tags: sushiOriginal.tags,
      discoverableInMall: sushiOriginal.discoverableInMall,
      mallId: sushiOriginal.mallId,
      floor: sushiOriginal.floor,
      unitNumber: sushiOriginal.unitNumber,
    })
    .where(eq(agents.id, SUSHI_AGENT_ID));

  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

async function createMallClient(allowedSkills?: string[]) {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: {
      name: `c20d-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      allowedSkills: allowedSkills ?? [
        "search_merchants",
        "get_merchant",
        "get_mall_info",
      ],
    },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

async function skill(
  token: string,
  name: string,
  payload: Record<string, unknown> = {},
) {
  return app.inject({
    method: "POST",
    url: `/api/agents/${MALL_AGENT_ID}/skills/${name}`,
    headers: { authorization: `Bearer ${token}` },
    payload,
  });
}

describe("C20d：后台商场 API", () => {
  it("无 token → 401", async () => {
    const mall = await app.inject({ method: "GET", url: "/api/admin/mall" });
    expect(mall.statusCode).toBe(401);

    const merchants = await app.inject({
      method: "GET",
      url: "/api/admin/mall/merchants",
    });
    expect(merchants.statusCode).toBe(401);

    const patchMall = await app.inject({
      method: "PATCH",
      url: "/api/admin/mall",
      payload: { name: "不应成功" },
    });
    expect(patchMall.statusCode).toBe(401);

    const patchMerchant = await app.inject({
      method: "PATCH",
      url: `/api/admin/mall/merchants/${SUSHI_AGENT_ID}`,
      payload: { tags: ["x"] },
    });
    expect(patchMerchant.statusCode).toBe(401);
  });

  it("改 tags → search_merchants 反映变化", async () => {
    const client = await createMallClient(["search_merchants"]);

    const before = await skill(client.token, "search_merchants", {
      tags: ["测试标签C20d"],
    });
    expect(before.statusCode).toBe(200);
    const beforeBody = before.json() as { merchants: Array<{ id: string }> };
    expect(beforeBody.merchants.some((m) => m.id === SUSHI_AGENT_ID)).toBe(false);

    const patched = await app.inject({
      method: "PATCH",
      url: `/api/admin/mall/merchants/${SUSHI_AGENT_ID}`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { tags: ["日料", "安静", "测试标签C20d"] },
    });
    expect(patched.statusCode).toBe(200);
    const patchedBody = patched.json() as {
      merchant: { tags: string[]; agent_id: string };
    };
    expect(patchedBody.merchant.agent_id).toBe(SUSHI_AGENT_ID);
    expect(patchedBody.merchant.tags).toContain("测试标签C20d");

    try {
      const after = await skill(client.token, "search_merchants", {
        tags: ["测试标签C20d"],
      });
      expect(after.statusCode).toBe(200);
      const afterBody = after.json() as {
        merchants: Array<{ id: string; tags: string[] }>;
      };
      const sushi = afterBody.merchants.find((m) => m.id === SUSHI_AGENT_ID);
      expect(sushi).toBeTruthy();
      expect(sushi!.tags).toContain("测试标签C20d");
    } finally {
      await app.inject({
        method: "PATCH",
        url: `/api/admin/mall/merchants/${SUSHI_AGENT_ID}`,
        headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
        payload: { tags: sushiOriginal.tags },
      });
    }
  });

  it("discoverable false → 不在 search，不在商场 card（get_mall_info 楼层计数）", async () => {
    const client = await createMallClient([
      "search_merchants",
      "get_merchant",
      "get_mall_info",
    ]);

    const infoBefore = await skill(client.token, "get_mall_info");
    expect(infoBefore.statusCode).toBe(200);
    const floorsBefore = (
      infoBefore.json() as {
        floors: Array<{ floor: number; merchant_count: number }>;
      }
    ).floors;
    const floor5Before = floorsBefore.find((f) => f.floor === 5)?.merchant_count ?? 0;
    expect(floor5Before).toBeGreaterThanOrEqual(1);

    const searchBefore = await skill(client.token, "search_merchants", {});
    expect(searchBefore.statusCode).toBe(200);
    expect(
      (searchBefore.json() as { merchants: Array<{ id: string }> }).merchants.some(
        (m) => m.id === SUSHI_AGENT_ID,
      ),
    ).toBe(true);

    const patched = await app.inject({
      method: "PATCH",
      url: `/api/admin/mall/merchants/${SUSHI_AGENT_ID}`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { discoverable_in_mall: false },
    });
    expect(patched.statusCode).toBe(200);
    expect(
      (patched.json() as { merchant: { discoverable_in_mall: boolean } }).merchant
        .discoverable_in_mall,
    ).toBe(false);

    try {
      const searchAfter = await skill(client.token, "search_merchants", {});
      expect(searchAfter.statusCode).toBe(200);
      expect(
        (searchAfter.json() as { merchants: Array<{ id: string }> }).merchants.some(
          (m) => m.id === SUSHI_AGENT_ID,
        ),
      ).toBe(false);

      const getHidden = await skill(client.token, "get_merchant", {
        merchant_id: SUSHI_AGENT_ID,
      });
      expect(getHidden.statusCode).toBe(404);

      const infoAfter = await skill(client.token, "get_mall_info");
      expect(infoAfter.statusCode).toBe(200);
      const floorsAfter = (
        infoAfter.json() as {
          floors: Array<{ floor: number; merchant_count: number }>;
        }
      ).floors;
      const floor5After = floorsAfter.find((f) => f.floor === 5)?.merchant_count ?? 0;
      expect(floor5After).toBe(floor5Before - 1);
    } finally {
      await app.inject({
        method: "PATCH",
        url: `/api/admin/mall/merchants/${SUSHI_AGENT_ID}`,
        headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
        payload: { discoverable_in_mall: true },
      });
    }
  });
});
