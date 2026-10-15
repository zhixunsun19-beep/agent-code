import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
  externalCalls,
  externalClients,
  films,
  halls,
  showtimes,
  ticketOrders,
} from "@agent-code/db";
import { and, eq, gt } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { checkInByPickupCode } from "../src/cinema-checkin";
import { validateCoupleSeats, wouldLeaveOrphanSeats } from "../src/cinema-seat-rules";
import { buildSeatMap } from "../src/cinema-seats";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c19e";
const CINEMA_AGENT_ID = "c1000000-0000-4000-8000-000000000099";
const CINEMA_ID = "a1000000-0000-4000-8000-000000000001";
const HALL_ONE = "b1000000-0000-4000-8000-000000000001";
const FILM_ID = "f1000000-0000-4000-8000-000000000001";

const db = createDb(databaseUrl);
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
const createdShowtimeIds: string[] = [];

afterAll(async () => {
  for (const id of createdOrderIds) {
    await db.delete(ticketOrders).where(eq(ticketOrders.id, id));
  }
  for (const id of createdShowtimeIds) {
    await db.delete(showtimes).where(eq(showtimes.id, id));
  }
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

async function createClient() {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name: `c19e-${Date.now()}-${Math.random().toString(16).slice(2)}` },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

async function issueTicketNear(
  startsAt: Date,
): Promise<{ orderId: string; pickupCode: string; showtimeId: string }> {
  const create = await app.inject({
    method: "POST",
    url: "/api/admin/cinema/showtimes",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: {
      film_id: FILM_ID,
      hall_id: HALL_ONE,
      starts_at: startsAt.toISOString(),
      price_cents: 4500,
      language: "mandarin",
      format: "2D",
    },
  });
  expect(create.statusCode).toBe(201);
  const showtimeId = (create.json() as { id: string }).id;
  createdShowtimeIds.push(showtimeId);

  const client = await createClient();
  const map = await buildSeatMap(db, showtimeId, frozenNow);
  const cells = map.body.seats as Array<{
    label: string;
    status: string;
    kind?: string;
    row: string;
    col: number;
  }>;
  const [hallRow] = await db.select().from(halls).where(eq(halls.id, HALL_ONE)).limit(1);
  const meta = {
    rowCount: hallRow!.rowCount,
    seatsPerRow: hallRow!.seatsPerRow,
    blockedSeats: hallRow!.blockedSeats ?? [],
    couplePairs: (hallRow!.couplePairs as string[][]) ?? [],
    accessibleSeats: hallRow!.accessibleSeats ?? [],
  };
  const occupied = new Set(
    cells.filter((s) => s.status === "sold" || s.status === "held").map((s) => s.label),
  );
  const available = cells.filter((s) => s.status === "available" && s.kind === "standard");
  let seats: string[] | null = null;
  for (let i = 0; i < available.length - 1; i++) {
    if (available[i]!.row !== available[i + 1]!.row) continue;
    if (available[i + 1]!.col !== available[i]!.col + 1) continue;
    const group = [available[i]!.label, available[i + 1]!.label];
    if (!validateCoupleSeats(group, meta.couplePairs).ok) continue;
    if (wouldLeaveOrphanSeats(meta, occupied, group).orphan) continue;
    seats = group;
    break;
  }
  expect(seats).toBeTruthy();

  // hold with now far before start so stop-sale doesn't block
  const holdNow = new Date(startsAt.getTime() - 2 * 60 * 60 * 1000);
  const holdApp = buildApp({
    logger: false,
    db,
    chatModel: createFakeChatModel(),
    adminToken: ADMIN_TOKEN,
    webBaseUrl: "http://localhost:3000",
    apiBaseUrl: "http://localhost:4000",
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => holdNow,
  });
  const held = await holdApp.inject({
    method: "POST",
    url: `/api/agents/${CINEMA_AGENT_ID}/skills/hold_seats`,
    headers: { authorization: `Bearer ${client.token}` },
    payload: {
      showtime_id: showtimeId,
      seats: seats!,
      contact_name: "检票客",
      contact_phone: "13800002222",
    },
  });
  expect(held.statusCode).toBe(201);
  const body = held.json() as { order_id: string; confirm_url: string };
  createdOrderIds.push(body.order_id);
  const token = body.confirm_url.split("/t/")[1]!;
  const confirm = await holdApp.inject({
    method: "POST",
    url: `/api/tickets/confirm/${token}`,
    payload: { action: "confirm" },
  });
  expect(confirm.statusCode).toBe(200);
  const pickupCode = (confirm.json() as { pickup_code: string }).pickup_code;
  await holdApp.close();

  const get = await app.inject({
    method: "GET",
    url: `/api/tickets/confirm/${token}`,
  });
  expect(get.statusCode).toBe(200);
  const view = get.json() as { pickup_code?: string; pickup_qr_data_url?: string };
  expect(view.pickup_code).toBe(pickupCode);
  expect(view.pickup_qr_data_url?.startsWith("data:image/png;base64,")).toBe(true);

  return { orderId: body.order_id, pickupCode, showtimeId };
}

describe("C19e：检票与取票二维码", () => {
  it("无 token → 401；外部调检票能力名 → 404", async () => {
    const noAuth = await app.inject({
      method: "GET",
      url: "/api/admin/cinema/checkin?pickup_code=123456",
    });
    expect(noAuth.statusCode).toBe(401);

    const client = await createClient();
    const ext = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/checkin`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { pickup_code: "123456" },
    });
    expect(ext.statusCode).toBe(404);
  });

  it("时间窗口正反例；重复核销；退票后拒绝", async () => {
    // 开场定在 2099-10-25 12:00 北京 = UTC 04:00。
    // 用远期年份避开种子场次窗口（本卡自建场次，撞场会被服务器 409 挡掉），
    // 做法与 cinema-c19b.test.ts 一致。
    const startsAt = new Date("2099-10-25T04:00:00.000Z");
    const { pickupCode, orderId } = await issueTicketNear(startsAt);

    // 太早：开场前 2 小时
    const tooEarly = await checkInByPickupCode(
      db,
      CINEMA_ID,
      pickupCode,
      new Date(startsAt.getTime() - 2 * 60 * 60 * 1000),
    );
    expect(tooEarly.status).toBe(400);
    expect((tooEarly.body as { error: string }).error).toBe("checkin_too_early");

    // 窗口内：开场前 10 分钟
    const ok = await checkInByPickupCode(
      db,
      CINEMA_ID,
      pickupCode,
      new Date(startsAt.getTime() - 10 * 60 * 1000),
    );
    expect(ok.status).toBe(200);

    // 重复
    const again = await checkInByPickupCode(
      db,
      CINEMA_ID,
      pickupCode,
      new Date(startsAt.getTime() - 5 * 60 * 1000),
    );
    expect(again.status).toBe(409);
    expect((again.body as { error: string }).error).toBe("already_checked_in");

    // 另开一场测散场后 + 退票后
    const starts2 = new Date("2099-10-26T04:00:00.000Z");
    const second = await issueTicketNear(starts2);
    const afterEnd = await checkInByPickupCode(
      db,
      CINEMA_ID,
      second.pickupCode,
      new Date(starts2.getTime() + 5 * 60 * 60 * 1000),
    );
    expect(afterEnd.status).toBe(400);
    expect((afterEnd.body as { error: string }).error).toBe("checkin_too_late");

    // 模拟退票
    await db
      .update(ticketOrders)
      .set({ status: "refunded", pickupCode: null, updatedAt: new Date() })
      .where(eq(ticketOrders.id, second.orderId));
    // 恢复码再查（用库内状态）
    await db
      .update(ticketOrders)
      .set({ pickupCode: second.pickupCode, status: "refunded" })
      .where(eq(ticketOrders.id, second.orderId));
    const refunded = await checkInByPickupCode(
      db,
      CINEMA_ID,
      second.pickupCode,
      new Date(starts2.getTime() - 10 * 60 * 1000),
    );
    expect(refunded.status).toBe(409);
    void orderId;
    void films;
    void and;
    void gt;
  });
});
