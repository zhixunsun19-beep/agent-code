import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
  externalCalls,
  externalClients,
  halls,
  showtimes,
  ticketOrders,
} from "@agent-code/db";
import { and, eq, gt } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import {
  validateCoupleSeats,
  wouldLeaveOrphanSeats,
} from "../src/cinema-seat-rules";
import { buildSeatMap } from "../src/cinema-seats";
import { TICKET_PENDING_TTL_MS } from "../src/cinema-tickets";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c18d";
const CINEMA_AGENT_ID = "c1000000-0000-4000-8000-000000000099";

const db = createDb(databaseUrl);
let frozenNow = new Date("2026-10-07T02:00:00.000Z"); // 北京 10:00
const fake = createFakeChatModel();
const app = buildApp({
  logger: false,
  db,
  chatModel: fake,
  adminToken: ADMIN_TOKEN,
  webBaseUrl: "http://localhost:3000",
  apiBaseUrl: "http://localhost:4000",
  externalRateLimiter: createRateLimiter({ limit: 5000 }),
  externalNow: () => frozenNow,
});

const createdClientIds: string[] = [];
const createdOrderIds: string[] = [];

async function createClient(allowedSkills?: string[]) {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: {
      name: `c18d-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      allowedSkills,
    },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

async function skill(token: string, name: string, payload: Record<string, unknown> = {}) {
  return app.inject({
    method: "POST",
    url: `/api/agents/${CINEMA_AGENT_ID}/skills/${name}`,
    headers: { authorization: `Bearer ${token}` },
    payload,
  });
}

async function pickFutureShowtime(): Promise<{
  showtimeId: string;
  priceCents: number;
}> {
  // C19c：挑普通时段（北京 12–18 点）场次，adult 单价仍等于基础票价，不断言期望
  const candidates = await db
    .select({
      id: showtimes.id,
      priceCents: showtimes.priceCents,
      startsAt: showtimes.startsAt,
    })
    .from(showtimes)
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .where(and(eq(showtimes.isOnSale, true), gt(showtimes.startsAt, frozenNow)));
  const normal = candidates.find((s) => {
    const hour = new Date(s.startsAt.getTime() + 8 * 60 * 60 * 1000).getUTCHours();
    return hour >= 12 && hour < 18;
  });
  const show = normal ?? candidates[0];
  expect(show).toBeTruthy();
  return { showtimeId: show!.id, priceCents: show!.priceCents };
}

/** 从座位图取 n 个当前 available 座位（C19d：避开拆情侣 / 留孤座） */
async function pickAvailableSeats(showtimeId: string, n: number): Promise<string[]> {
  const map = await buildSeatMap(db, showtimeId, frozenNow);
  expect(map.status).toBe(200);
  const cells = map.body.seats as Array<{
    label: string;
    status: string;
    kind?: string;
    row: string;
    col: number;
  }>;
  const [hallRow] = await db
    .select({
      rowCount: halls.rowCount,
      seatsPerRow: halls.seatsPerRow,
      blockedSeats: halls.blockedSeats,
      couplePairs: halls.couplePairs,
      accessibleSeats: halls.accessibleSeats,
    })
    .from(showtimes)
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .where(eq(showtimes.id, showtimeId))
    .limit(1);
  const meta = {
    rowCount: hallRow?.rowCount ?? Number(map.body.row_count),
    seatsPerRow: hallRow?.seatsPerRow ?? Number(map.body.seats_per_row),
    blockedSeats: hallRow?.blockedSeats ?? [],
    couplePairs: (hallRow?.couplePairs as string[][]) ?? [],
    accessibleSeats: hallRow?.accessibleSeats ?? [],
  };
  const occupied = new Set(
    cells.filter((s) => s.status === "sold" || s.status === "held").map((s) => s.label),
  );
  const available = cells.filter((s) => s.status === "available");

  if (n === 2) {
    for (let i = 0; i < available.length; i++) {
      for (let j = i + 1; j < available.length; j++) {
        const group = [available[i]!.label, available[j]!.label];
        if (!validateCoupleSeats(group, meta.couplePairs).ok) continue;
        if (wouldLeaveOrphanSeats(meta, occupied, group).orphan) continue;
        // 优先同排相邻
        if (
          available[i]!.row === available[j]!.row &&
          Math.abs(available[i]!.col - available[j]!.col) === 1
        ) {
          return group;
        }
      }
    }
  }

  for (const cell of available) {
    const group = [cell.label];
    if (n > 1) break;
    if (!validateCoupleSeats(group, meta.couplePairs).ok) continue;
    if (wouldLeaveOrphanSeats(meta, occupied, group).orphan) continue;
    return group;
  }

  // 回退：取前 n 个（旧路径）；若仍不行由调用方断言失败
  const labels = available.map((s) => s.label);
  expect(labels.length).toBeGreaterThanOrEqual(n);
  return labels.slice(0, n);
}

afterAll(async () => {
  if (createdOrderIds.length > 0) {
    for (const id of createdOrderIds) {
      await db.delete(ticketOrders).where(eq(ticketOrders.id, id));
    }
  }
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

describe("C18d：影票锁座与出票", () => {
  it("锁座后座位图显示 held；确认出票得取票码；座位变 sold", async () => {
    const client = await createClient();
    const pick = await pickFutureShowtime();
    const [seat] = await pickAvailableSeats(pick.showtimeId, 1);

    const held = await skill(client.token, "hold_seats", {
      showtime_id: pick.showtimeId,
      seats: [seat],
      contact_name: "张三",
      contact_phone: "13812345678",
    });
    expect(held.statusCode).toBe(201);
    const body = held.json() as {
      order_id: string;
      status: string;
      total_cents: number;
      confirm_url: string;
    };
    createdOrderIds.push(body.order_id);
    expect(body.status).toBe("pending_confirm");
    expect(body.total_cents).toBe(pick.priceCents);
    expect(body.confirm_url).toMatch(/^http:\/\/localhost:3000\/t\//);

    const map = await skill(client.token, "get_seat_map", { showtime_id: pick.showtimeId });
    expect(map.statusCode).toBe(200);
    const seats = (map.json() as { seats: Array<{ label: string; status: string }> }).seats;
    expect(seats.find((s) => s.label === seat)?.status).toBe("held");

    const token = body.confirm_url.split("/t/")[1]!;
    const confirm = await app.inject({
      method: "POST",
      url: `/api/tickets/confirm/${token}`,
      payload: { action: "confirm" },
    });
    expect(confirm.statusCode).toBe(200);
    const issued = confirm.json() as { status: string; pickup_code: string };
    expect(issued.status).toBe("issued");
    expect(issued.pickup_code).toMatch(/^\d{6}$/);

    const again = await app.inject({
      method: "POST",
      url: `/api/tickets/confirm/${token}`,
      payload: { action: "confirm" },
    });
    expect(again.statusCode).toBe(200);
    expect((again.json() as { status: string }).status).toBe("issued");

    const status = await skill(client.token, "get_ticket_status", { order_id: body.order_id });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({
      status: "issued",
      pickup_code: issued.pickup_code,
    });

    const map2 = await skill(client.token, "get_seat_map", { showtime_id: pick.showtimeId });
    const seats2 = (map2.json() as { seats: Array<{ label: string; status: string }> }).seats;
    expect(seats2.find((s) => s.label === seat)?.status).toBe("sold");
  });

  it("时钟 +10 分钟懒过期，座位释放", async () => {
    const client = await createClient();
    const pick = await pickFutureShowtime();
    const [seat] = await pickAvailableSeats(pick.showtimeId, 1);

    const held = await skill(client.token, "hold_seats", {
      showtime_id: pick.showtimeId,
      seats: [seat],
      contact_name: "过期",
      contact_phone: "13900000000",
    });
    expect(held.statusCode).toBe(201);
    const orderId = (held.json() as { order_id: string }).order_id;
    createdOrderIds.push(orderId);

    frozenNow = new Date(frozenNow.getTime() + TICKET_PENDING_TTL_MS + 1000);

    const status = await skill(client.token, "get_ticket_status", { order_id: orderId });
    expect(status.statusCode).toBe(200);
    expect((status.json() as { status: string }).status).toBe("expired");

    const map = await skill(client.token, "get_seat_map", { showtime_id: pick.showtimeId });
    const seats = (map.json() as { seats: Array<{ label: string; status: string }> }).seats;
    expect(seats.find((s) => s.label === seat)?.status).toBe("available");

    frozenNow = new Date("2026-10-07T02:00:00.000Z");
  });

  it("伪造令牌 / body status:issued / 不存在的确认能力不能出票", async () => {
    const client = await createClient();
    const pick = await pickFutureShowtime();
    const [seat] = await pickAvailableSeats(pick.showtimeId, 1);

    const withStatus = await skill(client.token, "hold_seats", {
      showtime_id: pick.showtimeId,
      seats: [seat],
      contact_name: "安全",
      contact_phone: "13700001111",
      status: "issued",
    });
    expect(withStatus.statusCode).toBe(400);

    const ok = await skill(client.token, "hold_seats", {
      showtime_id: pick.showtimeId,
      seats: [seat],
      contact_name: "安全",
      contact_phone: "13700001111",
    });
    expect(ok.statusCode).toBe(201);
    const body = ok.json() as { order_id: string; confirm_url: string };
    createdOrderIds.push(body.order_id);

    const forged = await app.inject({
      method: "POST",
      url: "/api/tickets/confirm/not-a-real-token-value-xxx",
      payload: { action: "confirm" },
    });
    expect(forged.statusCode).toBe(404);

    const fakeSkill = await skill(client.token, "confirm_ticket", { order_id: body.order_id });
    expect(fakeSkill.statusCode).toBe(404);

    const [row] = await db
      .select()
      .from(ticketOrders)
      .where(eq(ticketOrders.id, body.order_id))
      .limit(1);
    expect(row?.status).toBe("pending_confirm");
    expect(row?.pickupCode).toBeNull();
  });

  it("客户端价格字段被忽略，合计按服务端场次价", async () => {
    const client = await createClient();
    const pick = await pickFutureShowtime();
    const seats = await pickAvailableSeats(pick.showtimeId, 2);

    const held = await skill(client.token, "hold_seats", {
      showtime_id: pick.showtimeId,
      seats,
      contact_name: "计价",
      contact_phone: "13600002222",
      total_cents: 1,
      price_cents: 1,
    });
    expect(held.statusCode).toBe(201);
    const body = held.json() as { order_id: string; total_cents: number; seat_count: number };
    createdOrderIds.push(body.order_id);
    expect(body.seat_count).toBe(2);
    expect(body.total_cents).toBe(2 * pick.priceCents);
    expect(body.total_cents).not.toBe(1);
  });

  it("并发同座只成一单", async () => {
    // 两个不同调用方抢同一座：一方 201，另一方 409。
    // （同一调用方同座会走 C21g 判重返回原单，不在此测）
    const a = await createClient();
    const b = await createClient();
    const pick = await pickFutureShowtime();
    const [seat] = await pickAvailableSeats(pick.showtimeId, 1);

    const [first, second] = await Promise.all([
      skill(a.token, "hold_seats", {
        showtime_id: pick.showtimeId,
        seats: [seat],
        contact_name: "抢座甲",
        contact_phone: "13500000001",
      }),
      skill(b.token, "hold_seats", {
        showtime_id: pick.showtimeId,
        seats: [seat],
        contact_name: "抢座乙",
        contact_phone: "13500000002",
      }),
    ]);

    const codes = [first.statusCode, second.statusCode].sort();
    expect(codes).toEqual([201, 409]);
    for (const response of [first, second]) {
      if (response.statusCode === 201) {
        createdOrderIds.push((response.json() as { order_id: string }).order_id);
      }
    }
  });

  it("已开场不能锁；座位>6 → 400；查别人订单 → 404", async () => {
    const a = await createClient();
    const b = await createClient();
    const pick = await pickFutureShowtime();

    const tooMany = await skill(a.token, "hold_seats", {
      showtime_id: pick.showtimeId,
      seats: ["A1", "A2", "A3", "A4", "B1", "B2", "B3"],
      contact_name: "太多",
      contact_phone: "13400000000",
    });
    expect(tooMany.statusCode).toBe(400);

    const [anyShow] = await db
      .select({ id: showtimes.id, startsAt: showtimes.startsAt })
      .from(showtimes)
      .where(eq(showtimes.isOnSale, true))
      .limit(1);
    expect(anyShow).toBeTruthy();

    const savedNow = frozenNow;
    frozenNow = new Date(anyShow!.startsAt.getTime() + 60_000);
    const startedHold = await skill(a.token, "hold_seats", {
      showtime_id: anyShow!.id,
      seats: ["E1"],
      contact_name: "迟到",
      contact_phone: "13300000000",
    });
    expect(startedHold.statusCode).toBe(409);
    expect((startedHold.json() as { error: string }).error).toBe("showtime_started");
    frozenNow = savedNow;

    const [seat] = await pickAvailableSeats(pick.showtimeId, 1);
    const held = await skill(a.token, "hold_seats", {
      showtime_id: pick.showtimeId,
      seats: [seat],
      contact_name: "A",
      contact_phone: "13200000001",
    });
    expect(held.statusCode).toBe(201);
    const orderId = (held.json() as { order_id: string }).order_id;
    createdOrderIds.push(orderId);

    const peek = await skill(b.token, "get_ticket_status", { order_id: orderId });
    expect(peek.statusCode).toBe(404);
  });

  it("取消释放座位；确认页 GET 展示影院影片等信息", async () => {
    const client = await createClient();
    const pick = await pickFutureShowtime();
    const [seat] = await pickAvailableSeats(pick.showtimeId, 1);

    const held = await skill(client.token, "hold_seats", {
      showtime_id: pick.showtimeId,
      seats: [seat],
      contact_name: "取消客",
      contact_phone: "13100000000",
    });
    expect(held.statusCode).toBe(201);
    const body = held.json() as { order_id: string; confirm_url: string };
    createdOrderIds.push(body.order_id);
    const token = body.confirm_url.split("/t/")[1]!;

    const get = await app.inject({
      method: "GET",
      url: `/api/tickets/confirm/${token}`,
    });
    expect(get.statusCode).toBe(200);
    const view = get.json() as {
      cinema_name: string;
      film_title: string;
      hall_name: string;
      seats: string[];
      total_cents: number;
      note: string;
    };
    expect(view.cinema_name).toContain("演示用");
    expect(view.film_title.length).toBeGreaterThan(0);
    expect(view.hall_name.length).toBeGreaterThan(0);
    expect(view.seats).toEqual([seat]);
    expect(view.note).toMatch(/虚拟币|不是真钱|不收费/);

    const cancel = await app.inject({
      method: "POST",
      url: `/api/tickets/confirm/${token}`,
      payload: { action: "cancel" },
    });
    expect(cancel.statusCode).toBe(200);
    expect((cancel.json() as { status: string }).status).toBe("cancelled");

    const map = await skill(client.token, "get_seat_map", { showtime_id: pick.showtimeId });
    const seats = (map.json() as { seats: Array<{ label: string; status: string }> }).seats;
    expect(seats.find((s) => s.label === seat)?.status).toBe("available");
  });
});
