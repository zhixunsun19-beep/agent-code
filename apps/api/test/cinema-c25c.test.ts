/**
 * C25c：我的电影票（只读列表 + 详情 + 申请退票）。
 *
 * 覆盖：
 * - 列表只含本人票（别人的票不出现）
 * - 别人的票详情 → 404（不暴露存在与否）
 * - 后台检票后状态变化（已检票）
 * - 退款金额 / 截止时间与 C19f 规则一致（**全额退、无手续费**）
 * - 退票必须真人确认：申请后票仍有效，只是不进pending 状态
 * - 过截止时间不能退
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  cinemas,
  createDb,
  externalClients,
  films,
  halls,
  personalProfile,
  showtimes,
  ticketOrders,
} from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { ASSISTANT_ALLOWED_SKILLS } from "../src/assistant/whitelist";
import { createRateLimiter } from "../src/external-rate-limit";
import { checkInByPickupCode } from "../src/cinema-checkin";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c25c";
const ORG_ID = "a0000000-0000-4000-8000-000000000001";

const CINEMA_ID = "c25c0000-0000-4000-8000-000000000001";
const HALL_ID = "c25c0000-0000-4000-8000-0000000000a1";
const FILM_ID = "c25c0000-0000-4000-8000-0000000000b1";
const SHOWTIME_ID = "c25c0000-0000-4000-8000-0000000000c1";

const db = createDb(databaseUrl);
const fake = createFakeChatModel();

/** 场次：2099-06-01 北京 14:00 ��� UTC 06:00） */
const startsAt = new Date("2099-06-01T06:00:00.000Z");
/** 开场前 60 分钟 = 13:00，北京；退票截止 = 开场前 30 分钟 = 13:30 */
let now = new Date(startsAt.getTime() - 60 * 60 * 1000);

let gateway: ReturnType<typeof buildApp>;
let myApp: ReturnType<typeof buildApp>;
let otherApp: ReturnType<typeof buildApp>;
let myId: string;
let otherId: string;
const createdOrderIds: string[] = [];

async function makeCustomer(name: string) {
  const res = await gateway.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name, allowedSkills: [...ASSISTANT_ALLOWED_SKILLS] },
  });
  const body = res.json() as { id: string; token: string };
  await db
    .insert(personalProfile)
    .values({ clientId: body.id, displayName: name, phone: "13800003333" })
    .onConflictDoUpdate({
      target: personalProfile.clientId,
      set: { displayName: name, phone: "13800003333" },
    });
  return body;
}

function appFor(token: string) {
  return buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: fake,
    personalClientToken: token,
    externalNow: () => now,
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
  });
}

/** 直接造一张已出票、已付款的票（省得每次走锁座+确认） */
async function seedIssuedTicket(clientId: string, seats: string[], pickupCode: string) {
  const [row] = await db
    .insert(ticketOrders)
    .values({
      cinemaId: CINEMA_ID,
      showtimeId: SHOWTIME_ID,
      seats,
      seatCount: seats.length,
      totalCents: seats.length * 5000,
      lineItems: seats.map((seat) => ({
        seat,
        ticket_type: "adult",
        unit_price_cents: 5000,
      })),
      contactName: "测试",
      contactPhone: "13800003333",
      status: "issued",
      confirmTokenHash: `c25c-hash-${pickupCode}`,
      sourceClientId: clientId,
      pickupCode,
      confirmedAt: now,
      paymentStatus: "paid_virtual",
      paidAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  createdOrderIds.push(row!.id);
  return row!.id;
}

beforeAll(async () => {
  gateway = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: createFakeChatModel(),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
  });

  await db.insert(cinemas).values({
    id: CINEMA_ID,
    organizationId: ORG_ID,
    name: "C25c 测试影城",
    address: "我的票测试路 3 号",
    stopSaleMinutesBefore: 15,
    refundMinutesBefore: 30,
  });
  await db.insert(halls).values({
    id: HALL_ID,
    cinemaId: CINEMA_ID,
    name: "C25c 测试厅",
    rowCount: 3,
    seatsPerRow: 6,
    blockedSeats: [],
    couplePairs: [],
    accessibleSeats: [],
  });
  await db.insert(films).values({
    id: FILM_ID,
    title: "C25c 测试影片",
    durationMinutes: 100,
    ratingNote: "测试",
    isShowing: true,
  });
  await db.insert(showtimes).values({
    id: SHOWTIME_ID,
    filmId: FILM_ID,
    hallId: HALL_ID,
    startsAt,
    priceCents: 5000,
    isOnSale: true,
  });

  const me = await makeCustomer(`c25c-me-${Date.now()}`);
  myId = me.id;
  const other = await makeCustomer(`c25c-other-${Date.now()}`);
  otherId = other.id;
  myApp = appFor(me.token);
  otherApp = appFor(other.token);

  await seedIssuedTicket(myId, ["A1"], "111111");
  await seedIssuedTicket(otherId, ["A3"], "222222");
});

afterAll(async () => {
  for (const id of createdOrderIds) {
    await db.delete(ticketOrders).where(eq(ticketOrders.id, id));
  }
  await db.delete(showtimes).where(eq(showtimes.id, SHOWTIME_ID));
  await db.delete(films).where(eq(films.id, FILM_ID));
  await db.delete(halls).where(eq(halls.id, HALL_ID));
  await db.delete(cinemas).where(eq(cinemas.id, CINEMA_ID));
  await db.delete(externalClients).where(eq(externalClients.id, myId));
  await db.delete(externalClients).where(eq(externalClients.id, otherId));
  await myApp.close();
  await otherApp.close();
  await gateway.close();
  await db.$client.end();
});

describe("C25c 我的电影票", () => {
  it("列表只含本人票，别人的票不出现", async () => {
    const res = await myApp.inject({ method: "GET", url: "/api/personal/cinema/tickets" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { tickets: Array<{ order_id: string; pickup_code: string }> };
    expect(body.tickets.length).toBe(1);
    expect(body.tickets[0]!.pickup_code).toBe("111111");
    // 别人的取票码 222222 不该出现
    expect(JSON.stringify(body)).not.toContain("222222");
  });

  it("票详情含影片、场次时间、厅、座位、取票码", async () => {
    const list = (await myApp.inject({ method: "GET", url: "/api/personal/cinema/tickets" })).json() as {
      tickets: Array<{ order_id: string }>;
    };
    const id = list.tickets[0]!.order_id;
    const res = await myApp.inject({
      method: "GET",
      url: `/api/personal/cinema/tickets/${id}`,
    });
    expect(res.statusCode).toBe(200);
    const t = res.json() as Record<string, unknown>;
    expect(t.film_title).toBe("C25c 测试影片");
    expect(t.hall_name).toBe("C25c 测试厅");
    expect(t.seats).toEqual(["A1"]);
    expect(t.pickup_code).toBe("111111");
    expect(t.starts_at).toBe(startsAt.toISOString());
  });

  it("别人的票详情 → 404（不暴露存在与否）", async () => {
    // 拿到对方的订单 id（测试内部知道），但用我的身份查
    const [otherOrder] = await db
      .select({ id: ticketOrders.id })
      .from(ticketOrders)
      .where(eq(ticketOrders.pickupCode, "222222"));
    const res = await myApp.inject({
      method: "GET",
      url: `/api/personal/cinema/tickets/${otherOrder!.id}`,
    });
    expect(res.statusCode).toBe(404);
    expect((res.json() as { error: string }).error).toBe("ticket_order_not_found");
  });

  it("不存在的票 → 404（和别人的票同一个错误）", async () => {
    const res = await myApp.inject({
      method: "GET",
      url: "/api/personal/cinema/tickets/c25c0000-0000-4000-8000-00000000dead",
    });
    expect(res.statusCode).toBe(404);
    expect((res.json() as { error: string }).error).toBe("ticket_order_not_found");
  });

  it("退票截止时间 = 开场 − refund_minutes_before（与 C19f 同一公式）", async () => {
    const list = (await myApp.inject({ method: "GET", url: "/api/personal/cinema/tickets" })).json() as {
      tickets: Array<{ order_id: string }>;
    };
    const res = await myApp.inject({
      method: "GET",
      url: `/api/personal/cinema/tickets/${list.tickets[0]!.order_id}`,
    });
    const t = res.json() as { refund_deadline_at: string; refundable: boolean };
    // 影城配的 refundMinutesBefore = 30 → 开场前 30 分钟
    expect(new Date(t.refund_deadline_at).getTime()).toBe(startsAt.getTime() - 30 * 60 * 1000);
    // now = 开场前 60 分钟，尚未过截止时间 → 可退
    expect(t.refundable).toBe(true);
  });

  it("退款金额 = 已付金额（C19f 全额退，无手续费）", async () => {
    const list = (await myApp.inject({ method: "GET", url: "/api/personal/cinema/tickets" })).json() as {
      tickets: Array<{ order_id: string; total_cents: number; refund_preview_cents: number }>;
    };
    const t = list.tickets[0]!;
    expect(t.refund_preview_cents).toBe(t.total_cents);
  });

  it("申请退票只是发起：票仍有效，需真人确认才真退", async () => {
    const list = (await myApp.inject({ method: "GET", url: "/api/personal/cinema/tickets" })).json() as {
      tickets: Array<{ order_id: string }>;
    };
    const id = list.tickets[0]!.order_id;

    const res = await myApp.inject({
      method: "POST",
      url: `/api/personal/cinema/tickets/${id}/refund`,
    });
    expect(res.statusCode).toBe(200);

    // 关键：还没退——只写了 pending_action + 确认令牌
    const [row] = await db.select().from(ticketOrders).where(eq(ticketOrders.id, id));
    expect(row!.status).toBe("issued");
    expect(row!.pendingAction).toBe("refund");
    expect(row!.actionTokenHash).toBeTruthy();
  });

  it("过截止时间不能退 → refund_window_closed", async () => {
    const list = (await myApp.inject({ method: "GET", url: "/api/personal/cinema/tickets" })).json() as {
      tickets: Array<{ order_id: string }>;
    };
    const id = list.tickets[0]!.order_id;
    const base = now;
    // 推进到开场前 10 分钟（已过开场前 30 分钟的截止线）
    now = new Date(startsAt.getTime() - 10 * 60 * 1000);
    try {
      const res = await myApp.inject({
        method: "POST",
        url: `/api/personal/cinema/tickets/${id}/refund`,
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { error: string }).error).toBe("refund_window_closed");
    } finally {
      now = base;
    }
  });

  it("已检票的票不能退", async () => {
    const orderId = await seedIssuedTicket(myId, ["A5"], "333333");
    const base = now;
    // 检票要在检票窗口内，先把时间放到开场前 10 分钟
    now = new Date(startsAt.getTime() - 10 * 60 * 1000);
    try {
      const checked = await checkInByPickupCode(db, CINEMA_ID, "333333", now);
      expect(checked.status).toBe(200);

      const res = await myApp.inject({
        method: "POST",
        url: `/api/personal/cinema/tickets/${orderId}/refund`,
      });
      expect(res.statusCode).toBe(409);
      expect((res.json() as { error: string }).error).toBe("already_checked_in");
    } finally {
      now = base;
    }
  });

  it("后台检票后，列表状态变成已检票（checked_in_at 有值）", async () => {
    const orderId = await seedIssuedTicket(myId, ["A6"], "444444");
    const base = now;
    now = new Date(startsAt.getTime() - 10 * 60 * 1000);
    try {
      const res = await myApp.inject({
        method: "GET",
        url: `/api/personal/cinema/tickets/${orderId}`,
      });
      expect(res.statusCode).toBe(200);
      const before = res.json() as { checked_in_at: string | null; refundable: boolean };
      expect(before.checked_in_at).toBeNull();

      const checked = await checkInByPickupCode(db, CINEMA_ID, "444444", now);
      expect(checked.status).toBe(200);

      const after = await myApp.inject({
        method: "GET",
        url: `/api/personal/cinema/tickets/${orderId}`,
      });
      const t = after.json() as { checked_in_at: string | null; refundable: boolean };
      expect(t.checked_in_at).toBeTruthy();
      // 已检票 → 不可退
      expect(t.refundable).toBe(false);
    } finally {
      now = base;
    }
  });

  it("未带凭证 → 401/503（票页也要按顾客身份）", async () => {
    const anon = buildApp({
      logger: false,
      db,
      adminToken: ADMIN_TOKEN,
      apiBaseUrl: "http://localhost:4000",
      webBaseUrl: "http://localhost:3000",
      chatModel: fake,
      personalClientToken: null,
      externalRateLimiter: createRateLimiter({ limit: 5000 }),
    });
    const res = await anon.inject({ method: "GET", url: "/api/personal/cinema/tickets" });
    await anon.close();
    expect([401, 503]).toContain(res.statusCode);
  });

  it("退别人的票 → 404（不泄露存在）", async () => {
    const [otherOrder] = await db
      .select({ id: ticketOrders.id })
      .from(ticketOrders)
      .where(eq(ticketOrders.pickupCode, "222222"));
    const res = await myApp.inject({
      method: "POST",
      url: `/api/personal/cinema/tickets/${otherOrder!.id}/refund`,
    });
    expect(res.statusCode).toBe(404);
  });
});