/**
 * C20e：demo:mall 发现链（商场 → 餐厅 → 影院）→ 建议方案；不建订位/影票。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
  externalCalls,
  externalClients,
  reservations,
  ticketOrders,
} from "@agent-code/db";
import { eq, sql } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";
import { runDemoMall } from "../../../scripts/demo-mall";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c20e-demo";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const RESTAURANT_AGENT_ID = "c0000000-0000-4000-8000-000000000099";
const CINEMA_AGENT_ID = "c1000000-0000-4000-8000-000000000099";

const db = createDb(databaseUrl);

// 北京 14:00：营业中，今晚有场次，有晚间订位档
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");
const app = buildApp({
  logger: false,
  db,
  chatModel: createFakeChatModel(),
  adminToken: ADMIN_TOKEN,
  webBaseUrl: "http://localhost:3000",
  apiBaseUrl: "http://localhost:4000",
  externalRateLimiter: createRateLimiter({ limit: 5000 }),
  externalNow: () => frozenNow,
});

const createdClientIds: string[] = [];

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

async function countRows(table: typeof reservations | typeof ticketOrders): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(table);
  return Number(row?.n ?? 0);
}

describe("C20e：demo:mall 主流程（只读建议方案）", () => {
  it("入口→商场→餐厅→影院 discovery 链到建议方案；不新建订位或影票", async () => {
    const create = await app.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { name: `demo-mall-${Date.now()}` },
    });
    expect(create.statusCode).toBe(201);
    const { id, token } = create.json() as { id: string; token: string };
    createdClientIds.push(id);

    const reservationsBefore = await countRows(reservations);
    const ticketsBefore = await countRows(ticketOrders);

    const logs: string[] = [];
    const result = await runDemoMall({
      apiBase: "http://localhost:4000",
      clientToken: token,
      log: (line) => logs.push(line),
      fetchImpl: async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const pathAndQuery = url.replace(/^https?:\/\/[^/]+/, "");
        const response = await app.inject({
          method: (init?.method as "GET" | "POST" | undefined) ?? "GET",
          url: pathAndQuery,
          headers: Object.fromEntries(
            Object.entries((init?.headers as Record<string, string>) ?? {}).map(([k, v]) => [
              k.toLowerCase(),
              v,
            ]),
          ),
          payload: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        return new Response(response.body, {
          status: response.statusCode,
          headers: { "content-type": "application/json" },
        });
      },
    });

    const listed = await app.inject({ method: "GET", url: "/.well-known/agent.json" });
    const agents = (listed.json() as { agents: Array<{ business_type: string; card: string }> }).agents;
    expect(agents.filter((a) => a.business_type === "mall")).toHaveLength(1);
    expect(JSON.stringify(agents)).not.toContain("c2000000-0000-4000-8000-00000000ae01");
    expect(result.mallAgentId).toBe(MALL_AGENT_ID);
    expect(result.mallCardName.length).toBeGreaterThan(0);
    expect(result.restaurantAgentId).toBe(RESTAURANT_AGENT_ID);
    expect(result.restaurantName).toContain("川味");
    expect(result.cinemaAgentId).toBe(CINEMA_AGENT_ID);
    expect(result.walkMinutes).toBeGreaterThan(0);
    expect(result.suggestionLine).toContain("建议方案");
    expect(logs.some((line) => line.includes("建议方案"))).toBe(true);
    expect(logs.some((line) => line.includes("适合约会") || line.includes("餐厅"))).toBe(true);

    // 全程只读：不得新建订位或影票订单
    expect(await countRows(reservations)).toBe(reservationsBefore);
    expect(await countRows(ticketOrders)).toBe(ticketsBefore);
  });
});
