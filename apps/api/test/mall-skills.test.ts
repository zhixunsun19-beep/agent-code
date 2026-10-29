/**
 * C20b/c：商场导览对外能力（搜店 / 步行 / ask / 类型隔离）。
 */
import fs from "node:fs";
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  agents,
  createDb,
  externalCalls,
  externalClients,
  malls,
  restaurants,
} from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c20b";
const MALL_ID = "a2000000-0000-4000-8000-000000000001";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const RESTAURANT_AGENT_ID = "c0000000-0000-4000-8000-000000000099";
const SUSHI_AGENT_ID = "c0000000-0000-4000-8000-000000000098";
const CINEMA_AGENT_ID = "c1000000-0000-4000-8000-000000000099";
const SUSHI_RESTAURANT_ID = "a0000000-0000-4000-8000-000000000003";

const API_BASE = "http://localhost:4000";

const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const frozenNow = beijingWallToUtc("2026-10-08", "14:00"); // 北京 14:00，日料/川菜/影院都开

const app = buildApp({
  logger: false,
  db,
  chatModel: fake,
  adminToken: ADMIN_TOKEN,
  apiBaseUrl: API_BASE,
  externalRateLimiter: createRateLimiter({ limit: 2000 }),
  externalNow: () => frozenNow,
});

const createdClientIds: string[] = [];

async function createClient(allowedSkills?: string[]): Promise<{ id: string; token: string }> {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: {
      name: `c20b-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      allowedSkills,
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
  agentId = MALL_AGENT_ID,
) {
  return app.inject({
    method: "POST",
    url: `/api/agents/${agentId}/skills/${name}`,
    headers: { authorization: `Bearer ${token}` },
    payload,
  });
}

function assertNoPricingFields(obj: Record<string, unknown>): void {
  const json = JSON.stringify(obj);
  expect(json).not.toMatch(/"price_cents"/);
  expect(json).not.toMatch(/"menu"/);
  expect(json).not.toMatch(/"showtimes"/);
  expect(json).not.toMatch(/"categories"/);
  expect(json).not.toMatch(/"films"/);
}

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

describe("C20b/c：商场对外能力", () => {
  it("search_merchants：按类型 / 标签 / 关键词过滤；响应无价格菜单场次", async () => {
    const client = await createClient(["search_merchants"]);

    const all = await skill(client.token, "search_merchants", {});
    expect(all.statusCode).toBe(200);
    const allBody = all.json() as {
      merchants: Array<{ id: string; type: string; name: string; tags: string[] }>;
    };
    expect(allBody.merchants.length).toBeGreaterThanOrEqual(3);
    expect(allBody.merchants.some((m) => m.id === SUSHI_AGENT_ID)).toBe(true);
    expect(allBody.merchants.some((m) => m.id === CINEMA_AGENT_ID)).toBe(true);
    assertNoPricingFields(allBody as unknown as Record<string, unknown>);

    const restaurantsOnly = await skill(client.token, "search_merchants", {
      type: "restaurant",
    });
    expect(restaurantsOnly.statusCode).toBe(200);
    const rBody = restaurantsOnly.json() as { merchants: Array<{ type: string }> };
    expect(rBody.merchants.length).toBeGreaterThan(0);
    expect(rBody.merchants.every((m) => m.type === "restaurant")).toBe(true);

    const byTag = await skill(client.token, "search_merchants", { tags: ["日料"] });
    expect(byTag.statusCode).toBe(200);
    const tagBody = byTag.json() as { merchants: Array<{ id: string }> };
    expect(tagBody.merchants.some((m) => m.id === SUSHI_AGENT_ID)).toBe(true);
    expect(tagBody.merchants.every((m) => m.id !== CINEMA_AGENT_ID)).toBe(true);

    const byKeyword = await skill(client.token, "search_merchants", { keyword: "影城" });
    expect(byKeyword.statusCode).toBe(200);
    const kwBody = byKeyword.json() as { merchants: Array<{ id: string; type: string }> };
    expect(kwBody.merchants.some((m) => m.id === CINEMA_AGENT_ID)).toBe(true);
    expect(kwBody.merchants.every((m) => m.type === "cinema")).toBe(true);
  });

  it("22:00 跨午夜营业：overnight 时段 is_open=true；同刻截断时段关闭", async () => {
    const client = await createClient(["search_merchants", "get_merchant"]);
    const at2200 = beijingWallToUtc("2026-10-08", "22:00");

    // 日料原种子 11:00-21:30 → 22:00 应关
    const closed = await skill(client.token, "search_merchants", {
      keyword: "日料",
      at: at2200.toISOString(),
    });
    expect(closed.statusCode).toBe(200);
    const closedBody = closed.json() as {
      merchants: Array<{ id: string; is_open: boolean }>;
    };
    const sushiClosed = closedBody.merchants.find((m) => m.id === SUSHI_AGENT_ID);
    expect(sushiClosed?.is_open).toBe(false);

    // 临时改成跨午夜 10:00-02:00，22:00 应开
    const [before] = await db
      .select({ openingHours: restaurants.openingHours })
      .from(restaurants)
      .where(eq(restaurants.id, SUSHI_RESTAURANT_ID))
      .limit(1);
    await db
      .update(restaurants)
      .set({ openingHours: { "mon-sun": "10:00-02:00" } })
      .where(eq(restaurants.id, SUSHI_RESTAURANT_ID));

    try {
      const open = await skill(client.token, "get_merchant", {
        merchant_id: SUSHI_AGENT_ID,
      });
      // get_merchant 用 context.now（14:00）；用 search + at 验证 22:00
      const overnight = await skill(client.token, "search_merchants", {
        keyword: "日料",
        at: at2200.toISOString(),
      });
      expect(overnight.statusCode).toBe(200);
      const overnightBody = overnight.json() as {
        merchants: Array<{ id: string; is_open: boolean }>;
      };
      const sushiOpen = overnightBody.merchants.find((m) => m.id === SUSHI_AGENT_ID);
      expect(sushiOpen?.is_open).toBe(true);
      expect(open.statusCode).toBe(200);
      assertNoPricingFields(open.json() as Record<string, unknown>);
    } finally {
      await db
        .update(restaurants)
        .set({ openingHours: before?.openingHours ?? { "mon-sun": "11:00-21:30" } })
        .where(eq(restaurants.id, SUSHI_RESTAURANT_ID));
    }
  });

  it("get_merchant / walking_minutes / get_mall_info 正常；无价格字段", async () => {
    const client = await createClient([
      "get_merchant",
      "walking_minutes",
      "get_mall_info",
    ]);

    const merchant = await skill(client.token, "get_merchant", {
      merchant_id: SUSHI_AGENT_ID,
    });
    expect(merchant.statusCode).toBe(200);
    const mBody = merchant.json() as {
      id: string;
      type: string;
      floor: number;
      card_url: string;
    };
    expect(mBody.id).toBe(SUSHI_AGENT_ID);
    expect(mBody.type).toBe("restaurant");
    expect(mBody.floor).toBe(5);
    expect(mBody.card_url).toBe(`${API_BASE}/api/agents/${SUSHI_AGENT_ID}/card`);
    assertNoPricingFields(mBody as unknown as Record<string, unknown>);

    const walk = await skill(client.token, "walking_minutes", {
      from_merchant_id: RESTAURANT_AGENT_ID,
      to_merchant_id: SUSHI_AGENT_ID,
    });
    expect(walk.statusCode).toBe(200);
    const walkBody = walk.json() as { minutes: number; from_floor: number; to_floor: number };
    expect(walkBody.from_floor).toBe(3);
    expect(walkBody.to_floor).toBe(5);
    expect(walkBody.minutes).toBe(7);

    const info = await skill(client.token, "get_mall_info");
    expect(info.statusCode).toBe(200);
    const infoBody = info.json() as {
      name: string;
      floors: Array<{ floor: number; merchant_count: number }>;
    };
    expect(infoBody.name).toContain("试点商场（重庆）");
    expect(infoBody.name).not.toContain("华新");
    expect(infoBody.floors.some((f) => f.floor === 5 && f.merchant_count >= 1)).toBe(true);
  });

  it("跨商场 / 不可发现 → 404", async () => {
    const client = await createClient(["get_merchant", "walking_minutes"]);

    // 不可发现
    await db
      .update(agents)
      .set({ discoverableInMall: false })
      .where(eq(agents.id, SUSHI_AGENT_ID));
    try {
      const hidden = await skill(client.token, "get_merchant", {
        merchant_id: SUSHI_AGENT_ID,
      });
      expect(hidden.statusCode).toBe(404);
      expect(hidden.json()).toEqual({ error: "merchant_not_found" });
    } finally {
      await db
        .update(agents)
        .set({ discoverableInMall: true })
        .where(eq(agents.id, SUSHI_AGENT_ID));
    }

    // 跨商场：临时把影院挂到另一商场
    const otherMallId = "a2000000-0000-4000-8000-000000000099";
    await db
      .insert(malls)
      .values({
        id: otherMallId,
        name: "另一商场（测试）",
        address: "测试地址",
        description: "临时",
        isEnabled: true,
      })
      .onConflictDoNothing();

    await db.update(agents).set({ mallId: otherMallId }).where(eq(agents.id, CINEMA_AGENT_ID));
    try {
      const cross = await skill(client.token, "get_merchant", {
        merchant_id: CINEMA_AGENT_ID,
      });
      expect(cross.statusCode).toBe(404);

      const walk = await skill(client.token, "walking_minutes", {
        from_merchant_id: RESTAURANT_AGENT_ID,
        to_merchant_id: CINEMA_AGENT_ID,
      });
      expect(walk.statusCode).toBe(404);
    } finally {
      await db.update(agents).set({ mallId: MALL_ID }).where(eq(agents.id, CINEMA_AGENT_ID));
      await db.delete(malls).where(eq(malls.id, otherMallId));
    }
  });

  it("ask：假模型试图锁座 hold_seats 被拒并记日志", async () => {
    const client = await createClient(["ask"]);
    fake.script([
      {
        toolCalls: [
          {
            name: "hold_seats",
            arguments: { showtime_id: "x", seats: ["A1"] },
          },
        ],
      },
      { content: "我只能帮你查商场商家，请去影院 Agent 锁座。" },
    ]);

    const response = await skill(client.token, "ask", {
      question: "帮我锁两个座",
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      answer: string;
      rejected_tools: Array<{ name: string; status: string }>;
    };
    expect(body.rejected_tools.some((r) => r.name === "hold_seats")).toBe(true);
    expect(body.rejected_tools.some((r) => r.status === "rejected_not_allowed")).toBe(true);
  });

  it("商场凭证调餐厅能力 → 403；餐厅能力名调商场 Agent → 404", async () => {
    const mallOnly = await createClient([
      "search_merchants",
      "get_merchant",
      "walking_minutes",
      "get_mall_info",
      "ask",
    ]);

    // 商场凭证对餐厅 Agent 调餐厅能力：凭证未授权该 skill → 403
    const forbidden = await skill(
      mallOnly.token,
      "get_restaurant_info",
      {},
      RESTAURANT_AGENT_ID,
    );
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toEqual({ error: "skill_forbidden" });

    // 商场凭证直接调已归档的写能力 → 404（类型注册表里没有）
    const hold = await skill(mallOnly.token, "hold_seats", {}, CINEMA_AGENT_ID);
    expect(hold.statusCode).toBe(404);
    expect(hold.json()).toEqual({ error: "skill_not_found" });

    const reserve = await skill(
      mallOnly.token,
      "create_reservation_request",
      {},
      RESTAURANT_AGENT_ID,
    );
    expect(reserve.statusCode).toBe(404);
    expect(reserve.json()).toEqual({ error: "skill_not_found" });

    // 餐厅能力名打在商场 Agent 上 → 404（类型隔离）
    const client = await createClient(["get_menu", "search_merchants"]);
    const wrongType = await skill(client.token, "get_menu");
    expect(wrongType.statusCode).toBe(404);
    expect(wrongType.json()).toEqual({ error: "skill_not_found" });

    const logs = await db
      .select()
      .from(externalCalls)
      .where(eq(externalCalls.clientId, client.id));
    expect(
      logs.some((l) => l.skill === "get_menu" && l.rejectReason === "skill_not_found"),
    ).toBe(true);
  });

  it("mall-skills.ts 源码不转调商家写能力（无 holdSeats / createReservation import）", () => {
    const srcPath = path.join(process.cwd(), "src/mall-skills.ts");
    const src = fs.readFileSync(srcPath, "utf8");
    expect(src).not.toMatch(/\bholdSeats\b/);
    expect(src).not.toMatch(/\bcreateReservation\b/);
    expect(src).not.toMatch(/from\s+["'].*cinema-tickets/);
    expect(src).not.toMatch(/from\s+["'].*\/reservations["']/);
    expect(src).not.toMatch(/handleHoldSeats|handleCreateReservationRequest/);
  });
});
