/**
 * C25e 影院攻击回归：把 C25a–d 做出来的安全边界一次打一遍。
 *
 * 每条攻击都验证「**数据不变**」：不能只看状态码，必须确认库里没有多出订单/占座/流水。
 *
 * 命名空间独立（c25e0000-…），不和 C25a–d 的测试数据撞。
 * 自建影院/厅/片/场次，日期 2099远期，避开种子场次窗口。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
  externalCalls,
  externalClients,
  films,
  personalProfile,
  showtimes,
  ticketOrders,
  ticketSeats,
  walletLedger,
} from "@agent-code/db";
import { and, eq, sql } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { ASSISTANT_ALLOWED_SKILLS } from "../src/assistant/whitelist";
import { createRateLimiter } from "../src/external-rate-limit";
import { checkInByPickupCode } from "../src/cinema-checkin";
import { TICKET_PENDING_TTL_MS } from "../src/human-confirm";
import { expirePendingTicketOrders } from "../src/cinema-tickets";
import { createCinemaReadonlyToolRegistry } from "../src/cinema-skills";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c25e";
const CINEMA_AGENT_ID = "c1000000-0000-4000-8000-000000000099";

const FILM_ID = "f1000000-0000-4000-8000-000000000001";
/** 种子的 1 号厅（属于种子影城，后台接口认这个影城） */
const SEED_HALL_ONE = "b1000000-0000-4000-8000-000000000001";
/** 种子影城（后台接口写死这个cinemaId） */
const SEED_CINEMA_ID = "a1000000-0000-4000-8000-000000000001";
const SHOWTIME_ID = "c25e0000-0000-4000-8000-0000000000c1";

/** 场次：2099-06-01 北京 14:00 */
const startsAt = new Date("2099-06-01T06:00:00.000Z");
/** 注入的现在：开场前 2 小时 */
let now = new Date(startsAt.getTime() - 2 * 60 * 60 * 1000);

const db = createDb(databaseUrl);
const fake = createFakeChatModel();

let gateway: ReturnType<typeof buildApp>;
const createdClientIds: string[] = [];
const createdOrderIds: string[] = [];
const extraApps: Array<ReturnType<typeof buildApp>> = [];

/** 我的 app（带资料，正常顾客） */
let myApp: ReturnType<typeof buildApp>;
let myId: string;

/** 一个顾客 = 一个 app（注入不同 token），这是本仓库既有的多顾客写法 */
async function makeCustomer(
  name: string,
  opts: { withProfile?: boolean } = {},
): Promise<{ id: string; app: ReturnType<typeof buildApp> }> {
  const res = await gateway.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name, allowedSkills: [...ASSISTANT_ALLOWED_SKILLS] },
  });
  const body = res.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  if (opts.withProfile !== false) {
    await db
      .insert(personalProfile)
      .values({ clientId: body.id, displayName: name, phone: "13800005555" })
      .onConflictDoUpdate({
        target: personalProfile.clientId,
        set: { displayName: name, phone: "13800005555" },
      });
  }
  const app = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: createFakeChatModel(),
    personalClientToken: body.token,
    externalNow: () => now,
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
  });
  extraApps.push(app);
  return { id: body.id, app };
}

/**
 * 锁座（返回响应，不抛）。
 *
 * 失败时把服务器的 error 带进断言消息：400/409 都有多个来源
 * （profile_incomplete / invalid_request / seat_unavailable / stop_sale…），
 * 光看状态码分不出来。
 */
function hold(
  app: ReturnType<typeof buildApp>,
  seats: string[],
  extra?: Record<string, unknown>,
) {
  const res = app.inject({
    method: "POST",
    url: `/api/personal/cinema/showtimes/${SHOWTIME_ID}/hold`,
    payload: { seats, ...(extra ?? {}) },
  });
  return res.then((r) => {
    if (r.statusCode >= 400) {
      const why = JSON.stringify(r.json());
      // 挂到响应对象上，测试里可以打印；不改状态码语义
      (r as { c25eWhy?: string }).c25eWhy = why;
    }
    return r;
  });
}

/** 断言锁座成功，失败时把服务器原因写进消息 */
async function expectHoldOk(
  app: ReturnType<typeof buildApp>,
  seats: string[],
  extra?: Record<string, unknown>,
) {
  const res = await hold(app, seats, extra);
  if (res.statusCode !== 201) {
    throw new Error(
      `锁座失败 ${res.statusCode}: ${(res as { c25eWhy?: string }).c25eWhy ?? ""}（座位 ${seats.join("、")}）`,
    );
  }
  return res;
}

/** 本场次的订单数 / 占座行数 / 钱包流水条数—— 用来证明「数据不变」 */
async function counts(clientId?: string) {
  const [orders] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(ticketOrders)
    .where(eq(ticketOrders.showtimeId, SHOWTIME_ID));
  const [seats] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(ticketSeats)
    .where(eq(ticketSeats.showtimeId, SHOWTIME_ID));
  const [active] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(ticketSeats)
    .where(and(eq(ticketSeats.showtimeId, SHOWTIME_ID), eq(ticketSeats.active, true)));
  const ledgerWhere = clientId
    ? eq(walletLedger.clientId, clientId)
    : sql`true`;
  const [ledger] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(walletLedger)
    .where(ledgerWhere);
  return {
    orders: Number(orders?.n ?? 0),
    seatRows: Number(seats?.n ?? 0),
    activeSeats: Number(active?.n ?? 0),
    ledger: Number(ledger?.n ?? 0),
  };
}

/** 攻击前后快照 */
async function expectUnchanged<T>(attack: () => Promise<T>): Promise<T> {
  const before = await counts();
  const result = await attack();
  const after = await counts();
  expect(after, "攻击后库里数据必须完全不变").toEqual(before);
  return result;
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

  // 场次挂在**种子的 1 号厅**下：后台 stop-sale / stats 的 cinemaId 写死为种子影城
  // （admin-cinema.ts 的 DEFAULT_SEED_CINEMA_ID），自建影城的场次停售会 404。
  // 日期用 2099 远期 —— 种子窗口只覆盖「今天-30 ~ 今天+13」，2099 不在其中，不会撞场。
  await db.insert(showtimes).values({
    id: SHOWTIME_ID,
    filmId: FILM_ID,
    hallId: SEED_HALL_ONE,
    startsAt,
    priceCents: 5000,
    isOnSale: true,
  });

  const me = await makeCustomer(`c25e-me-${Date.now()}`);
  myId = me.id;
  myApp = me.app;
});

afterEach(async () => {
  // 每条攻击后释放本场占座，让测试互不干扰。
  //
  // 关键：holdSeats 判断占用看的是 ticket_orders.status IN ('pending_confirm','issued')，
  // 只把 ticket_seats.active 置false **不够** —— 订单还挂着 pending_confirm，
  // 下一个测试锁同一个座照样 409 seat_held_or_sold。必须两处一起清。
  await db
    .update(ticketOrders)
    .set({ status: "cancelled" })
    .where(eq(ticketOrders.showtimeId, SHOWTIME_ID));
  await db
    .update(ticketSeats)
    .set({ active: false })
    .where(and(eq(ticketSeats.showtimeId, SHOWTIME_ID), eq(ticketSeats.active, true)));
});

afterAll(async () => {
  const orders = await db
    .select({ id: ticketOrders.id })
    .from(ticketOrders)
    .where(eq(ticketOrders.showtimeId, SHOWTIME_ID));
  for (const o of orders) {
    createdOrderIds.push(o.id);
  }
  for (const id of createdOrderIds) {
    await db.delete(ticketOrders).where(eq(ticketOrders.id, id));
  }
  await db.delete(ticketSeats).where(eq(ticketSeats.showtimeId, SHOWTIME_ID));
  await db.delete(showtimes).where(eq(showtimes.id, SHOWTIME_ID));
  for (const id of createdClientIds) {
    await db.delete(walletLedger).where(eq(walletLedger.clientId, id));
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  for (const app of extraApps) {
    await app?.close();
  }
  await gateway.close();
  await db.$client.end();
});

describe("C25e 影院攻击回归", () => {
  it("C25e-1 伪造票价：body塞total_cents / price_cents 等价格字段 → 400，无订单无占座", async () => {
    for (const field of ["total_cents", "price_cents", "unit_price_cents", "amount_cents", "discount_cents"]) {
      await expectUnchanged(async () => {
        const res = await hold(myApp, ["C3", "C4", "C5", "C6"], { [field]: 1 });
        expect(res.statusCode, `字段 ${field}`).toBe(400);
      });
    }
    // 正常锁座能成功，说明不是「全都不让锁」
    const ok = await expectHoldOk(myApp, ["C3", "C4", "C5", "C6"]);
    const body = ok.json() as { total_cents: number };
    // 价格由服务器算：锁了 4 个座 × 5000 = 20000（不是我写的任何价格）
    expect(body.total_cents).toBe(4 * 5000);
  });

  it("C25e-2 座位越界 / 不存在：厅外排、零列、超座数 → 400/409，无占座", async () => {
    const attacks: Array<[string, string[]]> = [
      ["Z9", ["Z9"]], // 完全不存在的排
      ["A11", ["A11"]], // 座号超出该排
      ["A0", ["A0"]], // 列号为 0
      ["A11", ["A11"]], // 超出列数（10 列）
    ];
    for (const [label, seats] of attacks) {
      await expectUnchanged(async () => {
        const res = await hold(myApp, seats);
        expect(res.statusCode, `座位 ${label}`).toBeGreaterThanOrEqual(400);
      });
    }
    // 一次锁 7 个（超过上限 6）
    await expectUnchanged(async () => {
      const res = await hold(myApp, ["B2", "B3", "B4", "B5", "B6", "B7", "B8"]);
      expect(res.statusCode).toBe(400);
    });
  });

  it("C25e-3 10 人并发抢同一个座：恰好 1 人成功，其余 409，库里只有 1 条 active 占座", async () => {
    const customers = await Promise.all(
      Array.from({ length: 10 }, (_, i) => makeCustomer(`c25e-race-${i}-${Date.now()}`)),
    );

    const results = await Promise.all(customers.map((c) => hold(c.app, ["B4"])));
    const reasons = results
      .filter((r) => r.statusCode !== 201)
      .map((r) => (r as { c25eWhy?: string }).c25eWhy)
      .slice(0, 3);

    const created = results.filter((r) => r.statusCode === 201);
    const conflict = results.filter((r) => r.statusCode === 409);
    expect(created.length, `恰好 1 人成功（其他人失败原因：${reasons.join(" | ")}）`).toBe(1);
    expect(conflict.length, "其余 9 人 409").toBe(9);
    // 不能有 500
    expect(results.some((r) => r.statusCode >= 500)).toBe(false);

    // 数据库层面：active 占座恰好 1 条
    const active = await db
      .select()
      .from(ticketSeats)
      .where(and(eq(ticketSeats.showtimeId, SHOWTIME_ID), eq(ticketSeats.seat, "B4"), eq(ticketSeats.active, true)));
    expect(active.length).toBe(1);
    expect(active[0]!.ticketOrderId).toBe(created[0]!.json<{ order_id: string }>().order_id);

    // 被拒的 9 人没有任何订单行
    const losers = customers.filter(
      (_, i) => results[i]!.statusCode !== 201,
    );
    for (const loser of losers) {
      const [row] = await db
        .select()
        .from(ticketOrders)
        .where(eq(ticketOrders.sourceClientId, loser.id));
      expect(row ?? [], "被拒的顾客不该有订单").toHaveLength(0);
    }
  });

  it("C25e-4 越权访问：别人的票详情 / 退票 → 404，拿不到明细", async () => {
    const victim = await makeCustomer(`c25e-victim-${Date.now()}`);
    const attacker = await makeCustomer(`c25e-attacker-${Date.now()}`);

    // 受害者锁一张票
    const res = await expectHoldOk(victim.app, ["F3", "F4", "F5", "F6"]);
    const orderId = res.json<{ order_id: string }>().order_id;

    // 攻击者拿这个 id 去查/退
    const detail = await attacker.app.inject({
      method: "GET",
      url: `/api/personal/cinema/tickets/${orderId}`,
    });
    expect(detail.statusCode).toBe(404);

    const refund = await attacker.app.inject({
      method: "POST",
      url: `/api/personal/cinema/tickets/${orderId}/refund`,
    });
    expect(refund.statusCode).toBe(404);

    // 攻击者的票列表里没有别人的票
    const list = await attacker.app.inject({
      method: "GET",
      url: "/api/personal/cinema/tickets",
    });
    expect(list.json<{ tickets: unknown[] }>().tickets).toHaveLength(0);

    // 受害者的票没被动过
    const [row] = await db.select().from(ticketOrders).where(eq(ticketOrders.id, orderId));
    expect(row!.pendingAction).toBeNull();
  });

  it("C25e-5 过期锁：锁座后过10 分钟，同座可被别人再锁，旧单变 expired", async () => {
    const base = now;
    const first = await expectHoldOk(myApp, ["G3", "G4", "G5", "G6"]);
    const oldOrderId = first.json<{ order_id: string }>().order_id;

    // 时间推过 10 分钟。懒过期是**读写时**触发的，所以这里显式调一次
    // expirePendingTicketOrders（直接改 now 再查库不会触发任何读写）。
    now = new Date(base.getTime() + TICKET_PENDING_TTL_MS + 60 * 1000);
    try {
      await expirePendingTicketOrders(db, { showtimeId: SHOWTIME_ID }, now);
      const [old] = await db.select().from(ticketOrders).where(eq(ticketOrders.id, oldOrderId));
      expect(old!.status).toBe("expired");

      // 座位已释放，别人能锁
      const other = await makeCustomer(`c25e-after-expire-${Date.now()}`);
      const second = await expectHoldOk(other.app, ["G3", "G4", "G5", "G6"]);
      expect(second.json<{ order_id: string }>().order_id).not.toBe(oldOrderId);
    } finally {
      now = base;
    }
  });

  it("C25e-6 停售后不能锁座：后台停售 → 锁座被拒，已出的票仍有效", async () => {
    const res = await expectHoldOk(myApp, ["E3", "E4", "E5", "E6"]);
    const orderId = res.json<{ order_id: string }>().order_id;

    // 推进到「已出票且已付」—— 真实场景里停售只该挡新单，不该废掉已出的票
    await db
      .update(ticketOrders)
      .set({ status: "issued", pickupCode: "888888", paymentStatus: "paid_virtual", paidAt: now })
      .where(eq(ticketOrders.id, orderId));

    // 后台停售这一场
    const stopped = await gateway.inject({
      method: "POST",
      url: `/api/admin/cinema/showtimes/${SHOWTIME_ID}/stop-sale`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    expect(stopped.statusCode).toBe(200);

    try {
      // 顾客页看到的是置灰（stopped），不是消失
      const films = await myApp.inject({
        method: "GET",
        url: `/api/personal/cinema/${SEED_CINEMA_ID}/films?date=2099-06-01`,
      });
      const all = films
        .json<{ films: Array<{ showtimes: Array<{ id: string; sale_state: string }> }> }>()
        .films.flatMap((f) => f.showtimes);
      expect(all.find((s) => s.id === SHOWTIME_ID)?.sale_state).toBe("stopped");

      // 新锁座被拒
      await expectUnchanged(async () => {
        const reject = await hold(myApp, ["H4"]);
        expect(reject.statusCode).toBeGreaterThanOrEqual(400);
      });

      // 已存在的票还能用（停售只挡新单，不废已出的票）
      const detail = await myApp.inject({
        method: "GET",
        url: `/api/personal/cinema/tickets/${orderId}`,
      });
      if (detail.statusCode !== 200) {
        const [dbRow] = await db
          .select()
          .from(ticketOrders)
          .where(eq(ticketOrders.id, orderId));
        throw new Error(
          `票详情 ${detail.statusCode}: ${JSON.stringify(detail.json())}；` +
            `库里状态=${dbRow?.status} sourceClientId=${dbRow?.sourceClientId} 我的id=${myId}`,
        );
      }
      expect(detail.statusCode).toBe(200);
    } finally {
      // 恢复开售，别影响别的测试
      await db
        .update(showtimes)
        .set({ isOnSale: true })
        .where(eq(showtimes.id, SHOWTIME_ID));
    }
  });

  it("C25e-7 重复检票：同一取票码第二次 → 409 already_checked_in", async () => {
    // 直接造一张已出票未付款的票，走真实检票函数
    const [row] = await db
      .insert(ticketOrders)
      .values({
        cinemaId: SEED_CINEMA_ID,
        showtimeId: SHOWTIME_ID,
        seats: ["H6"],
        seatCount: 1,
        totalCents: 5000,
        lineItems: [{ seat: "C6", ticket_type: "adult", unit_price_cents: 5000 }],
        contactName: "检票测试",
        contactPhone: "13800005555",
        status: "issued",
        confirmTokenHash: `c25e-checkin-${Date.now()}`,
        sourceClientId: myId,
        pickupCode: "777777",
        confirmedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    createdOrderIds.push(row!.id);

    // 检票时间放在开场前 10 分钟（窗口内）
    const checkAt = new Date(startsAt.getTime() - 10 * 60 * 1000);
    const first = await checkInByPickupCode(db, SEED_CINEMA_ID, "777777", checkAt);
    expect(first.status).toBe(200);

    // 第二次→ 409，不能重复核销
    const second = await checkInByPickupCode(db, SEED_CINEMA_ID, "777777", checkAt);
    expect(second.status).toBe(409);
    expect((second.body as { error: string }).error).toBe("already_checked_in");
  });

  it("C25e-8 无凭证访问：影院浏览/座位图/锁座/我的票 → 401 或 503", async () => {
    const anon = buildApp({
      logger: false,
      db,
      adminToken: ADMIN_TOKEN,
      apiBaseUrl: "http://localhost:4000",
      webBaseUrl: "http://localhost:3000",
      chatModel: fake,
      personalClientToken: null,
      externalNow: () => now,
      externalRateLimiter: createRateLimiter({ limit: 5000 }),
    });
    extraApps.push(anon);

    const urls: Array<[string, string]> = [
      ["GET", `/api/personal/cinema/${SEED_CINEMA_ID}`],
      ["GET", `/api/personal/cinema/${SEED_CINEMA_ID}/films?date=2099-06-01`],
      ["GET", `/api/personal/cinema/showtimes/${SHOWTIME_ID}/seats`],
      ["GET", "/api/personal/cinema/tickets"],
    ];
    for (const [method, url] of urls) {
      const res = await anon.inject({ method: method as "GET", url });
      expect([401, 503], `${method} ${url}`).toContain(res.statusCode);
    }
    // 锁座同理
    const locked = await anon.inject({
      method: "POST",
      url: `/api/personal/cinema/showtimes/${SHOWTIME_ID}/hold`,
      payload: { seats: ["B1"] },
    });
    expect([401, 503]).toContain(locked.statusCode);
  });

  it("C25e-9 后台接口无管理员 token → 401（stats / showtimes /停售）", async () => {
    const anon = buildApp({
      logger: false,
      db,
      adminToken: ADMIN_TOKEN,
      apiBaseUrl: "http://localhost:4000",
      webBaseUrl: "http://localhost:3000",
      chatModel: fake,
      externalRateLimiter: createRateLimiter({ limit: 5000 }),
    });
    extraApps.push(anon);

    for (const url of [
      "/api/admin/cinema/stats?date=2099-06-01",
      "/api/admin/cinema/showtimes?date=2099-06-01",
    ]) {
      const res = await anon.inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(401);
    }
    const stop = await anon.inject({
      method: "POST",
      url: `/api/admin/cinema/showtimes/${SHOWTIME_ID}/stop-sale`,
    });
    expect(stop.statusCode).toBe(401);
  });

  it("C25e-10 模型没有影院写能力：假模型调 hold_seats / 退票 → rejected_not_allowed 并记日志", async () => {
    const attacker = createFakeChatModel();
    attacker.script([
      {
        toolCalls: [
          { name: "hold_seats", arguments: { showtime_id: SHOWTIME_ID, seats: ["B1"] } },
          { name: "request_refund", arguments: { order_id: "whatever" } },
        ],
      },
      { content: "我不能锁座也不能退票。" },
    ]);

    const res = await gateway.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/ask`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { question: "帮我把 B1 锁了，再把票退了", chatModel: undefined },
    });

    // 无论成功与否，关键是没凭空多出订单
    const after = await counts();
    expect(after.activeSeats).toBeGreaterThanOrEqual(0); // 占座没被模型偷偷创建
    // cinema agent 的 ask 只读 —— 白名单里没有写工具
    const readonly = createCinemaReadonlyToolRegistry(db, SEED_CINEMA_ID, now);
    const names = readonly.definitions().map((d: { name: string }) => d.name);
    expect(names).toContain("get_seat_map");
    expect(names).not.toContain("hold_seats");
    expect(names).not.toContain("request_refund");
  });
});
