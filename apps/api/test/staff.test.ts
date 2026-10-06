import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
  orderItems,
  orders,
  sessions,
  staffRequests,
  toolCalls,
  messages,
} from "@agent-code/db";
import { and, eq, inArray } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { countOpenStaffRequests } from "../src/staff";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c15";
const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const app = buildApp({ logger: false, db, chatModel: fake, adminToken: ADMIN_TOKEN });

const createdSessionIds: string[] = [];

async function createSession(codeId = "AC-T00003"): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/api/sessions",
    payload: { codeId },
  });
  expect(response.statusCode).toBe(201);
  const sessionId = response.json().sessionId as string;
  createdSessionIds.push(sessionId);
  return sessionId;
}

async function cleanup(): Promise<void> {
  for (const sessionId of createdSessionIds) {
    const orderRows = await db.select({ id: orders.id }).from(orders).where(eq(orders.sessionId, sessionId));
    const orderIds = orderRows.map((row) => row.id);
    if (orderIds.length > 0) {
      await db.delete(orderItems).where(inArray(orderItems.orderId, orderIds));
    }
    await db.delete(orders).where(eq(orders.sessionId, sessionId));
    await db.delete(staffRequests).where(eq(staffRequests.sessionId, sessionId));
    await db.delete(toolCalls).where(eq(toolCalls.sessionId, sessionId));
    await db.delete(messages).where(eq(messages.sessionId, sessionId));
    await db.delete(sessions).where(eq(sessions.id, sessionId));
  }
  createdSessionIds.length = 0;
}

afterAll(async () => {
  await cleanup();
  await app.close();
});

describe("C15a staff requests", () => {
  it("有效会话 POST 201；再 POST 200 仍一条 open；伪造 tableId 忽略", async () => {
    const sessionId = await createSession();

    const first = await app.inject({
      method: "POST",
      url: `/api/sessions/${sessionId}/staff-requests`,
      payload: { tableId: "forged-not-a-uuid", restaurantId: "also-forged" },
    });
    expect(first.statusCode).toBe(201);
    expect(first.json().request.message).toBe("已呼叫服务员，请稍候");
    expect(first.json().request.already_open).toBe(false);
    expect(await countOpenStaffRequests(db, sessionId)).toBe(1);

    const [row] = await db
      .select()
      .from(staffRequests)
      .where(and(eq(staffRequests.sessionId, sessionId), eq(staffRequests.status, "open")));
    expect(row?.tableId).toBe("b0000000-0000-4000-8000-000000000003");
    expect(row?.restaurantId).toBe("a0000000-0000-4000-8000-000000000002");

    const second = await app.inject({
      method: "POST",
      url: `/api/sessions/${sessionId}/staff-requests`,
      payload: {},
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().request.already_open).toBe(true);
    expect(second.json().request.message).toBe("已叫过，服务员正在来");
    expect(second.json().request.id).toBe(first.json().request.id);
    expect(await countOpenStaffRequests(db, sessionId)).toBe(1);
  });

  it("无 token 401；有 token 只列 open；resolve 后列表无、可再呼叫；resolve 幂等", async () => {
    const sessionId = await createSession();
    const created = await app.inject({
      method: "POST",
      url: `/api/sessions/${sessionId}/staff-requests`,
      payload: {},
    });
    expect(created.statusCode).toBe(201);
    const requestId = created.json().request.id as string;

    const noAuth = await app.inject({ method: "GET", url: "/api/admin/staff-requests" });
    expect(noAuth.statusCode).toBe(401);

    const listed = await app.inject({
      method: "GET",
      url: "/api/admin/staff-requests",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    expect(listed.statusCode).toBe(200);
    const requests = listed.json().requests as Array<{ id: string; table_label: string | null }>;
    expect(requests.some((row) => row.id === requestId)).toBe(true);
    const mine = requests.find((row) => row.id === requestId);
    expect(mine?.table_label).toBe("3");
    expect(mine).not.toHaveProperty("code_id");

    const resolved = await app.inject({
      method: "POST",
      url: `/api/admin/staff-requests/${requestId}/resolve`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: {},
    });
    expect(resolved.statusCode).toBe(200);

    const listedAfter = await app.inject({
      method: "GET",
      url: "/api/admin/staff-requests",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    expect(listedAfter.json().requests.some((row: { id: string }) => row.id === requestId)).toBe(
      false,
    );

    const again = await app.inject({
      method: "POST",
      url: `/api/admin/staff-requests/${requestId}/resolve`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: {},
    });
    expect(again.statusCode).toBe(200);
    expect(again.json().already_closed).toBe(true);

    const recreate = await app.inject({
      method: "POST",
      url: `/api/sessions/${sessionId}/staff-requests`,
      payload: {},
    });
    expect(recreate.statusCode).toBe(201);
    expect(await countOpenStaffRequests(db, sessionId)).toBe(1);
  });

  it("无效会话 404", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/sessions/99999999-9999-4999-8999-999999999999/staff-requests",
      payload: {},
    });
    expect(response.statusCode).toBe(404);
  });
});

describe("C15a2 call_staff tool", () => {
  it("假模型呼叫意图会调工具；重复仍一条 open；白名单外拒绝；伪造 table 参数被拒", async () => {
    const sessionId = await createSession();

    fake.script([
      { toolCalls: [{ name: "call_staff" }] },
      { content: "已帮你叫服务员，请稍候" },
    ]);

    const first = await app.inject({
      method: "POST",
      url: `/api/sessions/${sessionId}/messages`,
      payload: { content: "帮我叫服务员" },
    });
    expect(first.statusCode).toBe(200);
    expect(await countOpenStaffRequests(db, sessionId)).toBe(1);

    const logs = await db
      .select()
      .from(toolCalls)
      .where(and(eq(toolCalls.sessionId, sessionId), eq(toolCalls.toolName, "call_staff")));
    expect(logs.some((row) => row.status === "ok")).toBe(true);

    fake.script([
      { toolCalls: [{ name: "call_staff", arguments: { note: "加水" } }] },
      { content: "已叫过，服务员正在来" },
    ]);
    const second = await app.inject({
      method: "POST",
      url: `/api/sessions/${sessionId}/messages`,
      payload: { content: "再叫一下服务员" },
    });
    expect(second.statusCode).toBe(200);
    expect(await countOpenStaffRequests(db, sessionId)).toBe(1);

    fake.script([{ toolCalls: [{ name: "summon_waiter" }] }, { content: "不行" }]);
    const rejected = await app.inject({
      method: "POST",
      url: `/api/sessions/${sessionId}/messages`,
      payload: { content: "召唤侍应" },
    });
    expect(rejected.statusCode).toBe(200);
    const rejectedLogs = await db
      .select()
      .from(toolCalls)
      .where(and(eq(toolCalls.sessionId, sessionId), eq(toolCalls.toolName, "summon_waiter")));
    expect(rejectedLogs.some((row) => row.status === "rejected_not_allowed")).toBe(true);

    fake.script([
      {
        toolCalls: [
          {
            name: "call_staff",
            arguments: { tableId: "forged", restaurantId: "forged" },
          },
        ],
      },
      { content: "参数不对" },
    ]);
    const badArgs = await app.inject({
      method: "POST",
      url: `/api/sessions/${sessionId}/messages`,
      payload: { content: "叫服务员去假桌" },
    });
    expect(badArgs.statusCode).toBe(200);
    const badLogs = await db
      .select()
      .from(toolCalls)
      .where(and(eq(toolCalls.sessionId, sessionId), eq(toolCalls.toolName, "call_staff")));
    expect(badLogs.some((row) => row.status === "rejected_bad_args")).toBe(true);
    expect(await countOpenStaffRequests(db, sessionId)).toBe(1);
  });
});
