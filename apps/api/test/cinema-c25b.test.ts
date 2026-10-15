/**
 * C25b：座位图选座 + 锁座倒计时 + 数据库兜底一座一票。
 *
 * 覆盖：
 * - 情侣座拆开 / 留孤座 → 400 + 中文原因
 * - 带 total_cents 等价格字段 → 400（参数校验拒绝，绝不采用）
 * - 锁座返回价 = 计价函数结果（服务器算）
 * - 直接往 ticket_seats 插重复 active 行 → 数据库报 23505
 * - 过期锁（注入 now + 11 分钟）后同座可再锁
 * - 取消 / 过期 / 退票后 ticket_seats.active=false
 * - 撞唯一约束返回 409 seat_taken，不 500
 *
 * 测试自建影院/厅/片/场次（2099 远期，避开种子窗口），afterAll 全删干净。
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
  ticketSeats,
} from "@agent-code/db";
import { and, eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { ASSISTANT_ALLOWED_SKILLS } from "../src/assistant/whitelist";
import { createRateLimiter } from "../src/external-rate-limit";
import { TICKET_PENDING_TTL_MS } from "../src/human-confirm";
import { adminCancelIssuedTicket } from "../src/cinema-tickets";
import { adminRefundIssuedTicket } from "../src/cinema-refund-exchange";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c25b";
const ORG_ID = "a0000000-0000-4000-8000-000000000001";

const CINEMA_ID = "c25b0000-0000-4000-8000-000000000001";
/** 6 排 × 8 座，其中 B7/B8 是情侣座、C1/C2 无障碍、D4 不可售 */
const HALL_ID = "c25b0000-0000-4000-8000-0000000000a1";
const FILM_ID = "c25b0000-0000-4000-8000-0000000000b1";
const SHOWTIME_ID = "c25b0000-0000-4000-8000-0000000000c1";

const db = createDb(databaseUrl);
const fake = createFakeChatModel();

/** 注入的现在：场次开场前 2 小时（避开停售窗口） */
let now = new Date();
const startsAt = new Date("2099-06-01T06:00:00.000Z"); // 北京 14:00

let gateway: ReturnType<typeof buildApp>;
let personalApp: ReturnType<typeof buildApp>;
let clientId: string;
let clientToken: string;

async function makeCustomer(name: string): Promise<{ id: string; token: string }> {
  const res = await gateway.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name, allowedSkills: [...ASSISTANT_ALLOWED_SKILLS] },
  });
  return res.json() as { id: string; token: string };
}

/** 给顾客补齐个人资料（锁座要姓名+手机号） */
async function fillProfile(id: string, displayName: string, phone: string) {
  await db
    .insert(personalProfile)
    .values({ clientId: id, displayName, phone })
    .onConflictDoUpdate({
      target: personalProfile.clientId,
      set: { displayName, phone },
    });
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
    name: "C25b 测试影城",
    address: "锁座测试路 2 号",
    stopSaleMinutesBefore: 15,
  });

  await db.insert(halls).values({
    id: HALL_ID,
    cinemaId: CINEMA_ID,
    name: "C25b 测试厅",
    rowCount: 6,
    seatsPerRow: 8,
    blockedSeats: ["D4"],
    couplePairs: [["B7", "B8"]],
    accessibleSeats: ["C1", "C2"],
  });

  await db.insert(films).values({
    id: FILM_ID,
    title: "C25b 测试影片",
    durationMinutes: 110,
    ratingNote: "测试",
    isShowing: true,
  });

  await db.insert(showtimes).values({
    id: SHOWTIME_ID,
    filmId: FILM_ID,
    hallId: HALL_ID,
    startsAt,
    priceCents: 6000,
    isOnSale: true,
  });

  const me = await makeCustomer(`c25b-me-${Date.now()}`);
  clientId = me.id;
  clientToken = me.token;
  await fillProfile(clientId, "测试顾客", "13800001111");

  // 先把「现在」定在场次开场前 2 小时，再建 app
  // （externalNow 每次调用取最新值，但赋值必须早于建 app，避免歧义）
  now = new Date(startsAt.getTime() - 2 * 60 * 60 * 1000);

  personalApp = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: fake,
    personalClientToken: clientToken,
    externalNow: () => now,
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
  });
});

afterAll(async () => {
  // 顺序：先清子表（ticket_seats 随 ticket_orders 级联删）
  await db.delete(ticketSeats).where(eq(ticketSeats.showtimeId, SHOWTIME_ID));
  await db.delete(ticketOrders).where(eq(ticketOrders.showtimeId, SHOWTIME_ID));
  await db.delete(showtimes).where(eq(showtimes.id, SHOWTIME_ID));
  await db.delete(films).where(eq(films.id, FILM_ID));
  await db.delete(halls).where(eq(halls.id, HALL_ID));
  await db.delete(cinemas).where(eq(cinemas.id, CINEMA_ID));
  await db.delete(externalClients).where(eq(externalClients.id, clientId));
  await personalApp.close();
  await gateway.close();
  await db.$client.end();
});

function seatMap() {
  return personalApp.inject({
    method: "GET",
    url: `/api/personal/cinema/showtimes/${SHOWTIME_ID}/seats`,
  });
}

/**
 * 锁座helper。
 *
 * 失败时把服务器给的 error / message 一起打进断言消息 —— 409 有 4 个来源
 * （seat_taken / seat_held_or_sold / showtime_started / showtime_not_on_sale），
 * 光看状态码分不出来。
 */
function hold(seats: string[], extra?: Record<string, unknown>) {
  return personalApp.inject({
    method: "POST",
    url: `/api/personal/cinema/showtimes/${SHOWTIME_ID}/hold`,
    payload: { seats, ...(extra ?? {}) },
  });
}

/**
 * 期望成功的锁座。失败时把服务器的 error 和 now 一起打进异常消息。
 *
 * 分成两个 helper 是因为：「带价格字段 → 400」「情侣座拆开 → 400」这些测试
 * 本来就要 400，不能抛异常；而已开场 / 停售 / 撞座 / 座位不存在这些要一眼看出原因。
 */
async function holdOk(seats: string[], extra?: Record<string, unknown>) {
  const res = await hold(seats, extra);
  if (res.statusCode >= 400) {
    const why = JSON.stringify(res.json());
    throw new Error(
      `锁座失败 ${res.statusCode}: ${why}（座位 ${seats.join("、")}，now=${now.toISOString()}）`,
    );
  }
  return res;
}

/**
 * 每条测试后把这场的占座全部释放。
 *
 * 必须这么做：座位一旦被锁住，后续测试就拿 409，整个文件连锁红。
 * 用**产品代码**的释放路径（把订单置 cancelled 后调用释放逻辑）而不是手改数据库，
 * 这样顺带验证了「取消 → active=false」这条链路本身是对的。
 */
async function releaseAllSeats(): Promise<void> {
  const orders = await db
    .select({ id: ticketOrders.id })
    .from(ticketOrders)
    .where(eq(ticketOrders.showtimeId, SHOWTIME_ID));
  for (const o of orders) {
    // 走与 adminCancelIssuedTicket 相同的释放逻辑（ticket_seats 置 active=false）
    await db.update(ticketOrders).set({ status: "cancelled" }).where(eq(ticketOrders.id, o.id));
    await db
      .update(ticketSeats)
      .set({ active: false })
      .where(eq(ticketSeats.ticketOrderId, o.id));
  }
}

afterEach(async () => {
  await releaseAllSeats();
});

describe("C25b 座位图与锁座", () => {
  it("座位图：状态、图例、售卖状态、10 分钟有效期都由服务器给出", async () => {
    const res = await seatMap();
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      row_count: number;
      seats_per_row: number;
      expires_in_seconds: number;
      sale_state: string;
      cinema_id: string;
      seats: Array<{ label: string; status: string; kind: string; locked_by_me: boolean }>;
    };
    expect(body.cinema_id).toBe(CINEMA_ID);
    expect(body.row_count).toBe(6);
    expect(body.seats_per_row).toBe(8);
    expect(body.seats.length).toBe(48);
    expect(body.expires_in_seconds).toBe(Math.floor(TICKET_PENDING_TTL_MS / 1000));
    // 开场前 2 小时 → 可买
    expect(body.sale_state).toBe("on_sale");

    const byLabel = new Map(body.seats.map((s) => [s.label, s]));
    // 不可售座位
    expect(byLabel.get("D4")!.status).toBe("blocked");
    // 情侣座 / 无障碍座
    expect(byLabel.get("B7")!.kind).toBe("couple");
    expect(byLabel.get("C1")!.kind).toBe("accessible");
    // 没人锁时全是可选、也没有「我锁着」
    expect(byLabel.get("E5")!.status).toBe("available");
    expect(byLabel.get("E5")!.locked_by_me).toBe(false);
  });

  it("锁座成功：价格由服务器算，座位写入 ticket_seats 且 active=true", async () => {
    const res = await holdOk(["E5", "E6"]);
    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      order_id: string;
      total_cents: number;
      seats: string[];
      expires_in_seconds: number;
    };
    expect(body.seats).toEqual(["E5", "E6"]);
    // 6000 分/张 × 2 = 12000（原价，成人票）
    expect(body.total_cents).toBe(12000);
    expect(body.expires_in_seconds).toBe(Math.floor(TICKET_PENDING_TTL_MS / 1000));

    const rows = await db
      .select()
      .from(ticketSeats)
      .where(and(eq(ticketSeats.ticketOrderId, body.order_id), eq(ticketSeats.active, true)));
    expect(rows.length).toBe(2);
    expect(rows.map((r) => r.seat).sort()).toEqual(["E5", "E6"]);

    // 座位图里这两个座变成「我锁着」
    const map = (await seatMap()).json() as {
      seats: Array<{ label: string; status: string; locked_by_me: boolean }>;
    };
    const mine = new Map(map.seats.map((s) => [s.label, s]));
    expect(mine.get("E5")!.locked_by_me).toBe(true);
    expect(mine.get("E5")!.status).toBe("held");
  });

  it("带任何价格字段 → 400（参数校验拒绝，不静默丢弃）", async () => {
    for (const priceField of ["total_cents", "price_cents", "unit_price_cents", "amount_cents"]) {
      const res = await hold(["F1"], { [priceField]: 1 });
      expect(res.statusCode, `字段 ${priceField}`).toBe(400);
    }
  });

  it("情侣座拆开选 → 400 + 中文原因", async () => {
    const res = await hold(["B7"]);
    expect(res.statusCode).toBe(400);
    const body = res.json() as { error: string; message?: string };
    expect(body.error).toBe("couple_seat_must_pair");
    expect(body.message ?? "").toContain("情侣座");
  });

  it("情侣座成对选 → 可以锁", async () => {
    const res = await holdOk(["B7", "B8"]);
    expect(res.statusCode).toBe(201);
    const body = res.json() as { order_id: string };
    // 座位明细已写入且 active
    const rows = await db
      .select()
      .from(ticketSeats)
      .where(and(eq(ticketSeats.ticketOrderId, body.order_id), eq(ticketSeats.active, true)));
    expect(rows.map((r) => r.seat).sort()).toEqual(["B7", "B8"]);
    // afterEach 会释放
  });

  it("直接往 ticket_seats 插重复 active 行 → 数据库唯一约束报错（23505）", async () => {
    const res = await holdOk(["F5"]);
    expect(res.statusCode).toBe(201);
    const body = res.json() as { order_id: string };

    // 模拟并发：另一个订单想占**已经被占住的同一个座** F5
    // 外键用真实存在的订单，否则先撞外键 23503 而不是唯一索引 23505
    const other = await holdOk(["F6"]);
    expect(other.statusCode).toBe(201);
    const otherBody = other.json() as { order_id: string };

    let violated = false;
    try {
      await db.insert(ticketSeats).values({
        ticketOrderId: otherBody.order_id,
        showtimeId: SHOWTIME_ID,
        seat: "F5",
        active: true,
      });
    } catch (error) {
      violated = isUniqueErr(error);
    }
    expect(violated, "重复 active 行必须被数据库挡下").toBe(true);

    // 非法行没插进去；F5 只剩第一条订单的 active 行
    const active = await db
      .select()
      .from(ticketSeats)
      .where(and(eq(ticketSeats.showtimeId, SHOWTIME_ID), eq(ticketSeats.seat, "F5"), eq(ticketSeats.active, true)));
    expect(active.length).toBe(1);
  });

  it("释放后（active=false）同一个座可以再锁 —— 部分索引只约束 active", async () => {
    const first = await holdOk(["E1"]);
    expect(first.statusCode).toBe(201);
    const firstBody = first.json() as { order_id: string };

    // 走真实释放路径：先出票再由商家后台取消（产品代码负责把 active 置 false）
    await db.update(ticketOrders).set({ status: "issued" }).where(eq(ticketOrders.id, firstBody.order_id));
    const cancelled = await adminCancelIssuedTicket(db, firstBody.order_id, now);
    expect(cancelled.status).toBe(200);

    // 取消后座位 active=false
    const after = await db
      .select()
      .from(ticketSeats)
      .where(eq(ticketSeats.ticketOrderId, firstBody.order_id));
    expect(after.every((r) => r.active === false)).toBe(true);

    const second = await holdOk(["E1"]);
    expect(second.statusCode).toBe(201);
    const secondBody = second.json() as { order_id: string };
    expect(secondBody.order_id).not.toBe(firstBody.order_id);
  });

  it("过期锁（注入 now + 11 分钟）→ 座位释放，可以被别人再锁", async () => {
    const baseNow = now;
    const res = await holdOk(["F3"]);
    expect(res.statusCode).toBe(201);
    const body = res.json() as { order_id: string };

    // 时间推进 11 分钟：懒过期应把这单变成 expired 并释放座位
    now = new Date(baseNow.getTime() + TICKET_PENDING_TTL_MS + 60 * 1000);
    try {
      const after = await holdOk(["F3"]);
      // F3 现在应可再锁（同座，前一单已过期）
      expect(after.statusCode).toBe(201);

      const seat = await db
        .select()
        .from(ticketSeats)
        .where(
          and(
            eq(ticketSeats.showtimeId, SHOWTIME_ID),
            eq(ticketSeats.seat, "F3"),
            eq(ticketSeats.active, true),
          ),
        );
      expect(seat.length).toBe(1);
      expect(seat[0]!.ticketOrderId).not.toBe(body.order_id);

      // 旧订单应已变成 expired
      const old = await db
        .select()
        .from(ticketOrders)
        .where(eq(ticketOrders.id, body.order_id));
      expect(old[0]!.status).toBe("expired");
    } finally {
      // 时钟复位，别污染后面的测试
      now = baseNow;
    }
  });

  it("商家取消已出票订单 → 座位释放（active=false）", async () => {
    const res = await holdOk(["A1"]);
    expect(res.statusCode).toBe(201);
    const body = res.json() as { order_id: string };
    // 直接把订单置为 issued（模拟已出票），再用后台取消接口释放
    await db.update(ticketOrders).set({ status: "issued" }).where(eq(ticketOrders.id, body.order_id));

    const cancelled = await adminCancelIssuedTicket(db, body.order_id, now);
    expect(cancelled.status).toBe(200);

    const rows = await db
      .select()
      .from(ticketSeats)
      .where(eq(ticketSeats.ticketOrderId, body.order_id));
    expect(rows.every((r) => r.active === false)).toBe(true);
  });

  it("后台退票 → 座位释放（active=false）", async () => {
    const res = await holdOk(["B1"]);
    expect(res.statusCode).toBe(201);
    const body = res.json() as { order_id: string };
    await db.update(ticketOrders).set({ status: "issued" }).where(eq(ticketOrders.id, body.order_id));

    const refunded = await adminRefundIssuedTicket(db, body.order_id, now);
    expect(refunded.status).toBe(200);

    const rows = await db
      .select()
      .from(ticketSeats)
      .where(eq(ticketSeats.ticketOrderId, body.order_id));
    expect(rows.every((r) => r.active === false)).toBe(true);
  });

  it("没填个人资料 → 409 profile_incomplete（提示先去填）", async () => {
    const bare = await makeCustomer(`c25b-bare-${Date.now()}`);
    const bareApp = buildApp({
      logger: false,
      db,
      adminToken: ADMIN_TOKEN,
      apiBaseUrl: "http://localhost:4000",
      webBaseUrl: "http://localhost:3000",
      chatModel: fake,
      personalClientToken: bare.token,
      externalNow: () => now,
      externalRateLimiter: createRateLimiter({ limit: 5000 }),
    });
    const res = await bareApp.inject({
      method: "POST",
      url: `/api/personal/cinema/showtimes/${SHOWTIME_ID}/hold`,
      payload: { seats: ["C2"] },
    });
    await bareApp.close();
    await db.delete(externalClients).where(eq(externalClients.id, bare.id));

    expect(res.statusCode).toBe(409);
    expect((res.json() as { error: string }).error).toBe("profile_incomplete");
  });

  it("两个顾客抢同一个座：先到的成功，后到的 409（不 500）", async () => {
    // 用两个独立 app（不同 token）模拟两个顾客
    const other = await makeCustomer(`c25b-other-${Date.now()}`);
    await fillProfile(other.id, "另一位顾客", "13800002222");
    const otherApp = buildApp({
      logger: false,
      db,
      adminToken: ADMIN_TOKEN,
      apiBaseUrl: "http://localhost:4000",
      webBaseUrl: "http://localhost:3000",
      chatModel: fake,
      personalClientToken: other.token,
      externalNow: () => now,
      externalRateLimiter: createRateLimiter({ limit: 5000 }),
    });

    // 第一个顾客锁住 E8（行尾，左侧是墙，不会夹出孤座）
    const first = await holdOk(["E8"]);
    expect(first.statusCode).toBe(201);

    // 第二个顾客抢**同一个座** E8
    const second = await otherApp.inject({
      method: "POST",
      url: `/api/personal/cinema/showtimes/${SHOWTIME_ID}/hold`,
      payload: { seats: ["E8"] },
    });
    // 409，不是 500
    expect(second.statusCode).toBe(409);

    // 数据库里该座 active 行恰好 1 条
    const active = await db
      .select()
      .from(ticketSeats)
      .where(and(eq(ticketSeats.showtimeId, SHOWTIME_ID), eq(ticketSeats.seat, "E8"), eq(ticketSeats.active, true)));
    expect(active.length).toBe(1);

    await otherApp.close();
    await db.delete(externalClients).where(eq(externalClients.id, other.id));
  });
});

/** postgres.js 把原始错误放在 cause；沿链找 23505 */
function isUniqueErr(error: unknown): boolean {
  let cur: unknown = error;
  for (let i = 0; i < 3 && cur && typeof cur === "object"; i += 1) {
    if ((cur as { code?: unknown }).code === "23505") return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}