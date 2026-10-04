import path from "node:path";

import { agentCodes, agents, createDb, orderItems, orders, restaurants, sessions, tables } from "@agent-code/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";

// 测试由根目录的 `pnpm -r --if-present test` 启动，cwd 就是本包目录，仓库根在它上两级。
const repoRoot = path.resolve(process.cwd(), "../..");

config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL：请在仓库根目录创建 .env，或设置同名环境变量");
}

const db = createDb(databaseUrl);

// 故意不传 adminToken：这是公开接口
const app = buildApp({ logger: false, db });

const createdSessionIds: string[] = [];

afterAll(async () => {
  for (const id of createdSessionIds) {
    const orderRows = await db.select({ id: orders.id }).from(orders).where(eq(orders.sessionId, id));
    const orderIds = orderRows.map((row) => row.id);

    if (orderIds.length > 0) {
      await db.delete(orderItems).where(inArray(orderItems.orderId, orderIds));
    }

    await db.delete(orders).where(eq(orders.sessionId, id));
    await db.delete(sessions).where(eq(sessions.id, id));
  }

  await app.close();
  await db.$client.end();
});

function postSession(payload: Record<string, unknown>) {
  return app.inject({ method: "POST", url: "/api/sessions", payload });
}

async function countSessions(): Promise<number> {
  const [row] = await db.select({ value: sql<number>`count(*)::int` }).from(sessions);

  return row?.value ?? 0;
}

/** 按码从种子里查出对应的那几行，不写死 uuid */
async function findSeedRows(codeId: string) {
  const [row] = await db
    .select({
      agentId: agents.id,
      restaurantId: restaurants.id,
      tableId: tables.id,
      codeRowId: agentCodes.id,
    })
    .from(agentCodes)
    .innerJoin(agents, eq(agents.id, agentCodes.agentId))
    .innerJoin(restaurants, eq(restaurants.id, agents.restaurantId))
    .leftJoin(tables, eq(tables.id, agents.tableId))
    .where(eq(agentCodes.codeId, codeId));

  if (!row) {
    throw new Error(`种子数据里找不到码 ${codeId}，请先跑 pnpm db:seed`);
  }

  return row;
}

describe("POST /api/sessions", () => {
  it("AC-T00003 → 201，只返回 sessionId，落库的关联字段和种子里一致", async () => {
    const seed = await findSeedRows("AC-T00003");

    const response = await postSession({ codeId: "AC-T00003" });

    expect(response.statusCode).toBe(201);

    const body = response.json();
    expect(Object.keys(body)).toEqual(["sessionId"]);

    const sessionId: string = body.sessionId;
    createdSessionIds.push(sessionId);

    const [row] = await db.select().from(sessions).where(eq(sessions.id, sessionId));

    expect(row).toBeDefined();
    expect(row).toMatchObject({
      agentId: seed.agentId,
      restaurantId: seed.restaurantId,
      tableId: seed.tableId,
      agentCodeId: seed.codeRowId,
    });
  });

  it("body 里塞 tableId / restaurantId 也不会被采信", async () => {
    const seed = await findSeedRows("AC-T00003");

    const [tableOne] = await db
      .select({ id: tables.id })
      .from(tables)
      .where(and(eq(tables.restaurantId, seed.restaurantId), eq(tables.label, "1")));

    const response = await postSession({
      codeId: "AC-T00003",
      tableId: tableOne?.id,
      restaurantId: "99999999-9999-4999-8999-999999999999",
    });

    expect(response.statusCode).toBe(201);

    const sessionId: string = response.json().sessionId;
    createdSessionIds.push(sessionId);

    const [row] = await db.select().from(sessions).where(eq(sessions.id, sessionId));

    // 依然以码查到的为准：3 号桌、川味小馆
    expect(row).toMatchObject({
      agentId: seed.agentId,
      restaurantId: seed.restaurantId,
      tableId: seed.tableId,
    });
  });

  it("AC-DISABLED → 410，AC-ZZZZZZ → 404，两种都不建会话", async () => {
    const before = await countSessions();

    const disabled = await postSession({ codeId: "AC-DISABLED" });
    expect(disabled.statusCode).toBe(410);
    expect(disabled.json()).toEqual({ error: "code_disabled" });

    const missing = await postSession({ codeId: "AC-ZZZZZZ" });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: "code_not_found" });

    expect(await countSessions()).toBe(before);
  });

  it("body 缺 codeId、类型不对 → 400，也不建会话", async () => {
    const before = await countSessions();

    const payloads: Array<Record<string, unknown>> = [{}, { codeId: 123 }, { codeId: null }];

    for (const payload of payloads) {
      const response = await postSession(payload);

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: "invalid_request" });
    }

    expect(await countSessions()).toBe(before);
  });
});
