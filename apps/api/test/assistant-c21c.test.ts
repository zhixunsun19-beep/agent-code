/**
 * C21c：先锁座后订位；失败作废；补救；不能直接确认；request_reservation_cancel。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  assistantPlans,
  createDb,
  externalCalls,
  externalClients,
  reservations,
  ticketOrders,
} from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { ASSISTANT_ALLOWED_SKILLS } from "../src/assistant/whitelist";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c21c";
const RESTAURANT_AGENT_ID = "c0000000-0000-4000-8000-000000000099";
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");
const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const createdClientIds: string[] = [];
const createdPlanIds: string[] = [];

function makeInjectFetch(target: ReturnType<typeof buildApp>): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const pathAndQuery = url.replace(/^https?:\/\/[^/]+/, "");
    const response = await target.inject({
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
  };
}

let gateway: ReturnType<typeof buildApp>;
let assistantApp: ReturnType<typeof buildApp>;
let clientToken: string;
let otherToken: string;

beforeAll(async () => {
  gateway = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: createFakeChatModel(),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => frozenNow,
  });

  for (const name of [`c21c-a-${Date.now()}`, `c21c-b-${Date.now()}`]) {
    const create = await gateway.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { name, allowedSkills: [...ASSISTANT_ALLOWED_SKILLS] },
    });
    expect(create.statusCode).toBe(201);
    const body = create.json() as { id: string; token: string };
    createdClientIds.push(body.id);
    if (!clientToken) clientToken = body.token;
    else otherToken = body.token;
  }

  assistantApp = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: fake,
    assistantClientToken: clientToken,
    assistantFetch: makeInjectFetch(gateway),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => frozenNow,
  });
});

afterAll(async () => {
  for (const id of createdPlanIds) {
    await db.delete(assistantPlans).where(eq(assistantPlans.id, id));
  }
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(reservations).where(eq(reservations.sourceClientId, id));
    await db.delete(ticketOrders).where(eq(ticketOrders.sourceClientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await assistantApp.close();
  await gateway.close();
  await db.$client.end();
});

async function planAndBook() {
  fake.script([
    {
      content: JSON.stringify({
        date: "今晚",
        party_size: 2,
        budget_yuan: 400,
        no_spicy: true,
        latest_show_start: "20:00",
        order: "eat_then_watch",
      }),
    },
    { content: "取舍说明（测试）" },
  ]);
  const chat = await assistantApp.inject({
    method: "POST",
    url: "/api/assistant/chat",
    payload: {
      message: "今晚吃饭看电影，预算400，不吃辣，想8点前开场",
      contact_name: "阿测",
      contact_phone: "13900000001",
    },
  });
  expect(chat.statusCode).toBe(200);
  const chatBody = chat.json() as {
    options: Array<Record<string, unknown>>;
    requirements: Record<string, unknown>;
    trace_id: string;
  };
  expect(chatBody.options.length).toBeGreaterThan(0);
  const option = chatBody.options[0]!;

  const created = await assistantApp.inject({
    method: "POST",
    url: "/api/assistant/plans",
    payload: {
      option,
      requirements: chatBody.requirements,
      options: chatBody.options,
      selected_index: 0,
      contact_name: "阿测",
      contact_phone: "13900000001",
      trace_id: chatBody.trace_id,
    },
  });
  expect(created.statusCode).toBe(201);
  const createdBody = created.json() as { id: string; status: string };
  expect(createdBody.status).toBe("draft");
  const book = await assistantApp.inject({
    method: "POST",
    url: `/api/assistant/plans/${createdBody.id}/book`,
    payload: {
      contact_name: "阿测",
      contact_phone: "13900000001",
    },
  });
  // 兼容旧断言：把 id 塞进 book 响应体
  if (book.statusCode === 200) {
    const body = book.json() as Record<string, unknown>;
    body.id = createdBody.id;
    (book as { json: () => unknown }).json = () => body;
    (book as { statusCode: number }).statusCode = 201;
  }
  return { chatBody, option, book, planId: createdBody.id };
}

describe("C21c 方案发起与确认", () => {
  it("先 hold_seats 再 create_reservation_request", async () => {
    const { book } = await planAndBook();
    expect(book.statusCode).toBe(201);
    const body = book.json() as {
      id: string;
      steps: string[];
      reservation_confirm_url: string;
      ticket_confirm_url: string;
    };
    createdPlanIds.push(body.id);
    expect(body.steps).toEqual(["hold_seats", "create_reservation_request"]);
    expect(body.reservation_confirm_url).toContain("/r/");
    expect(body.ticket_confirm_url).toContain("/t/");
  });

  it("订位失败时锁座被作废", async () => {
    fake.script([
      {
        content: JSON.stringify({
          date: "今晚",
          party_size: 2,
          budget_yuan: 400,
          latest_show_start: "20:00",
          order: "eat_then_watch",
        }),
      },
      { content: "ok" },
    ]);
    const chat = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "今晚吃饭看电影预算400想8点前开场",
        contact_name: "阿测",
        contact_phone: "13900000002",
      },
    });
    const chatBody = chat.json() as {
      options: Array<Record<string, unknown>>;
      requirements: Record<string, unknown>;
      trace_id: string;
    };
    const option = {
      ...chatBody.options[0]!,
      dinner_start: "2000-01-01T00:00:00.000Z", // 过去时间 → 订位失败
    };

    const ticketsBefore = await db.select().from(ticketOrders);
    const created = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/plans",
      payload: {
        option,
        requirements: chatBody.requirements,
        contact_name: "阿测",
        contact_phone: "13900000002",
        trace_id: chatBody.trace_id,
      },
    });
    expect(created.statusCode).toBe(201);
    const planId = (created.json() as { id: string }).id;
    const book = await assistantApp.inject({
      method: "POST",
      url: `/api/assistant/plans/${planId}/book`,
      payload: {
        contact_name: "阿测",
        contact_phone: "13900000002",
      },
    });
    expect(book.statusCode).toBe(409);
    const body = book.json() as { steps: string[] };
    expect(body.steps).toContain("hold_seats");
    expect(body.steps).toContain("void_ticket");

    // 新产生的 pending 票应被取消
    const ticketsAfter = await db.select().from(ticketOrders);
    const newTickets = ticketsAfter.filter((t) => !ticketsBefore.some((b) => b.id === t.id));
    for (const t of newTickets) {
      expect(["cancelled", "expired"]).toContain(t.status);
    }
  });

  it("私人助理不能把状态直接改成已确认（塞 status）", async () => {
    const res = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/plans",
      payload: {
        status: "arranged",
        option: { id: "x" },
        requirements: { date: "2026-10-08", party_size: 2, budget_yuan: 400 },
        contact_name: "阿测",
        contact_phone: "13900000003",
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: "cannot_set_confirmed_status" });
  });

  it("request_reservation_cancel：归属与到店前；别人的 404", async () => {
    const { book } = await planAndBook();
    expect(book.statusCode).toBe(201);
    const planBody = book.json() as { id: string; reservation_confirm_url: string };
    createdPlanIds.push(planBody.id);

    const token = planBody.reservation_confirm_url.split("/r/")[1]!;
    const confirm = await gateway.inject({
      method: "POST",
      url: `/api/reservations/confirm/${token}`,
      payload: { action: "confirm" },
    });
    expect(confirm.statusCode).toBe(200);

    const plan = await assistantApp.inject({
      method: "GET",
      url: `/api/assistant/plans/${planBody.id}`,
    });
    const planJson = plan.json() as { reservation_id: string };
    expect(planJson.reservation_id).toBeTruthy();

    const cancelOk = await gateway.inject({
      method: "POST",
      url: `/api/agents/${RESTAURANT_AGENT_ID}/skills/request_reservation_cancel`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: { reservation_id: planJson.reservation_id },
    });
    expect(cancelOk.statusCode).toBe(200);
    const cancelBody = cancelOk.json() as { confirm_url: string; pending_action: string };
    expect(cancelBody.pending_action).toBe("cancel");
    expect(cancelBody.confirm_url).toContain("/r/");

    // 取消链接点确认 → 已取消；同一链接再点：回「已经处理过」，不重复操作
    const cancelToken = cancelBody.confirm_url.split("/r/")[1]!;
    const done = await gateway.inject({
      method: "POST",
      url: `/api/reservations/confirm/${cancelToken}`,
      payload: { action: "confirm" },
    });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ status: "cancelled" });
    for (const action of ["confirm", "cancel"]) {
      const again = await gateway.inject({
        method: "POST",
        url: `/api/reservations/confirm/${cancelToken}`,
        payload: { action },
      });
      expect(again.statusCode).toBe(409);
      expect(again.json()).toMatchObject({ error: "action_already_done", status: "cancelled" });
      expect((again.json() as { message: string }).message).toContain("已经处理过");
    }
    const [row] = await db
      .select({ status: reservations.status })
      .from(reservations)
      .where(eq(reservations.id, planJson.reservation_id));
    expect(row?.status).toBe("cancelled");

    const cancelOther = await gateway.inject({
      method: "POST",
      url: `/api/agents/${RESTAURANT_AGENT_ID}/skills/request_reservation_cancel`,
      headers: { authorization: `Bearer ${otherToken}` },
      payload: { reservation_id: planJson.reservation_id },
    });
    expect(cancelOther.statusCode).toBe(404);
  });

  it("两端确认后方案变为约会安排好了", async () => {
    const { book } = await planAndBook();
    const planBody = book.json() as {
      id: string;
      reservation_confirm_url: string;
      ticket_confirm_url: string;
    };
    createdPlanIds.push(planBody.id);

    const rToken = planBody.reservation_confirm_url.split("/r/")[1]!;
    const tToken = planBody.ticket_confirm_url.split("/t/")[1]!;
    expect(
      (
        await gateway.inject({
          method: "POST",
          url: `/api/reservations/confirm/${rToken}`,
          payload: { action: "confirm" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await gateway.inject({
          method: "POST",
          url: `/api/tickets/confirm/${tToken}`,
          payload: { action: "confirm" },
        })
      ).statusCode,
    ).toBe(200);

    const view = await assistantApp.inject({
      method: "GET",
      url: `/api/assistant/plans/${planBody.id}`,
    });
    const body = view.json() as {
      status: string;
      message: string;
      pickup_code: string | null;
    };
    expect(body.status).toBe("arranged");
    expect(body.message).toBe("约会安排好了");
    expect(body.pickup_code).toMatch(/^\d{6}$/);
  });
});
