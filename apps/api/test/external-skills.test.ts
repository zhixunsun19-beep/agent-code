import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
  externalCalls,
  externalClients,
  orders,
  sessions,
} from "@agent-code/db";
import { eq, sql } from "drizzle-orm";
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

const ADMIN_TOKEN = "test-admin-token-c17c";
const VENUE_AGENT_ID = "c0000000-0000-4000-8000-000000000099";
const TABLE_AGENT_ID = "c0000000-0000-4000-8000-000000000001";
const MA_PO_ITEM_ID = "f0000000-0000-4000-8000-000000000006";

const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const app = buildApp({
  logger: false,
  db,
  chatModel: fake,
  adminToken: ADMIN_TOKEN,
  apiBaseUrl: "http://localhost:4000",
  externalRateLimiter: createRateLimiter({ limit: 1000 }),
});

const createdClientIds: string[] = [];

async function createClient(allowedSkills?: string[]): Promise<{ id: string; token: string }> {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: {
      name: `c17c-${Date.now()}-${Math.random().toString(16).slice(2)}`,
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
  agentId = VENUE_AGENT_ID,
) {
  return app.inject({
    method: "POST",
    url: `/api/agents/${agentId}/skills/${name}`,
    headers: { authorization: `Bearer ${token}` },
    payload,
  });
}

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

describe("C17c：只读能力", () => {
  it("get_restaurant_info 正常", async () => {
    const client = await createClient();
    const response = await skill(client.token, "get_restaurant_info");
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      name: string;
      address: string;
      is_open: boolean;
      table_count: number;
    };
    expect(body.name).toBeTruthy();
    expect(body.table_count).toBe(10);
    expect(typeof body.is_open).toBe("boolean");
  });

  it("get_menu 只含在售菜，下架不出现", async () => {
    const client = await createClient();
    const response = await skill(client.token, "get_menu");
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      categories: Array<{ items: Array<{ id: string; name: string; price_cents: number }> }>;
    };
    const names = body.categories.flatMap((c) => c.items.map((i) => i.name));
    expect(names).toContain("麻婆豆腐");
    expect(names).not.toContain("毛血旺");
    expect(names).not.toContain("老鸭汤");
  });

  it("recommend_items 忽略假价格，总价等于服务端算价", async () => {
    const client = await createClient();
    const response = await skill(client.token, "recommend_items", {
      party_size: 3,
      budget_cents: 30000,
      constraints: { no_spicy: true },
      // 额外价格字段应被 schema 拒绝；下面另测合法请求
      total_cents: 1,
    });
    expect(response.statusCode).toBe(400);

    const ok = await skill(client.token, "recommend_items", {
      party_size: 3,
      budget_cents: 30000,
      constraints: { no_spicy: true },
    });
    expect(ok.statusCode).toBe(200);
    const body = ok.json() as {
      total_cents: number;
      items: Array<{ unit_price_cents: number; quantity: number; subtotal_cents: number }>;
    };
    const summed = body.items.reduce((sum, item) => sum + item.subtotal_cents, 0);
    expect(body.total_cents).toBe(summed);
    expect(body.items.every((item) => item.subtotal_cents === item.unit_price_cents * item.quantity)).toBe(
      true,
    );
  });

  it("ask：假模型试图调下单工具被拒并记录；不新建 session/order", async () => {
    const client = await createClient();
    const sessionsBefore = await db.select({ value: sql<number>`count(*)::int` }).from(sessions);
    const ordersBefore = await db.select({ value: sql<number>`count(*)::int` }).from(orders);

    fake.script([
      { toolCalls: [{ name: "create_draft_order", arguments: { party_size: 2, items: [] } }] },
      { content: "我只能帮你看菜单，不能直接下单。" },
    ]);

    const response = await skill(client.token, "ask", { question: "帮我下一单麻婆豆腐" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      answer: string;
      rejected_tools: Array<{ name: string; status: string }>;
    };
    expect(body.answer).toContain("不能直接下单");
    expect(body.rejected_tools.some((row) => row.name === "create_draft_order")).toBe(true);
    expect(body.rejected_tools.some((row) => row.status === "rejected_not_allowed")).toBe(true);

    const sessionsAfter = await db.select({ value: sql<number>`count(*)::int` }).from(sessions);
    const ordersAfter = await db.select({ value: sql<number>`count(*)::int` }).from(orders);
    expect(sessionsAfter[0]?.value).toBe(sessionsBefore[0]?.value);
    expect(ordersAfter[0]?.value).toBe(ordersBefore[0]?.value);
  });

  it("ask 超长问题 → 400", async () => {
    const client = await createClient();
    const response = await skill(client.token, "ask", { question: "啊".repeat(201) });
    expect(response.statusCode).toBe(400);
  });

  it("对桌位 Agent 调用 → 404", async () => {
    const client = await createClient();
    const response = await skill(client.token, "get_menu", {}, TABLE_AGENT_ID);
    expect(response.statusCode).toBe(404);
  });

  it("菜单价格与扫码菜单一致", async () => {
    const client = await createClient();
    const external = await skill(client.token, "get_menu");
    const scan = await app.inject({ method: "GET", url: "/api/codes/AC-T00001/menu" });
    expect(external.statusCode).toBe(200);
    expect(scan.statusCode).toBe(200);

    const extItems = (external.json() as { categories: Array<{ items: Array<{ id: string; price_cents: number }> }> })
      .categories.flatMap((c) => c.items);
    const scanItems = (
      scan.json() as { categories: Array<{ items: Array<{ id: string; priceCents: number }> }> }
    ).categories.flatMap((c) => c.items);

    const maPoExt = extItems.find((item) => item.id === MA_PO_ITEM_ID);
    const maPoScan = scanItems.find((item) => item.id === MA_PO_ITEM_ID);
    expect(maPoExt?.price_cents).toBe(maPoScan?.priceCents);
  });
});
