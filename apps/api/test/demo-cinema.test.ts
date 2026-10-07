import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients, ticketOrders } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { runDemoCinema } from "../../../scripts/demo-cinema";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c18e-demo";
const db = createDb(databaseUrl);

// 固定在营业日白天，保证有可售场次
const frozenNow = new Date("2026-10-07T02:00:00.000Z");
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
const createdOrderIds: string[] = [];

afterAll(async () => {
  for (const id of createdOrderIds) {
    await db.delete(ticketOrders).where(eq(ticketOrders.id, id));
  }
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

describe("C18e：demo:cinema 主流程（不等确认）", () => {
  it("读 Card → 锁出 pending_confirm 影票订单", async () => {
    const create = await app.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { name: `demo-cinema-${Date.now()}` },
    });
    expect(create.statusCode).toBe(201);
    const { id, token } = create.json() as { id: string; token: string };
    createdClientIds.push(id);

    const logs: string[] = [];
    const result = await runDemoCinema({
      apiBase: "http://localhost:4000",
      clientToken: token,
      waitForConfirm: false,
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

    expect(result.cardName.length).toBeGreaterThan(0);
    expect(result.orderId).toBeTruthy();
    expect(result.confirmUrl).toMatch(/\/t\//);
    expect(result.seats).toHaveLength(2);
    expect(result.finalStatus).toBe("pending_confirm");
    expect(logs.some((line) => line.includes("确认链接"))).toBe(true);
    expect(logs.some((line) => line.includes("选座"))).toBe(true);

    if (result.orderId) {
      createdOrderIds.push(result.orderId);
    }
  });
});
