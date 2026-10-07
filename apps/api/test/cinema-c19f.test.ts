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
import { and, eq, gt, ne } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { checkInByPickupCode } from "../src/cinema-checkin";
import {
  applyExchangeByActionTokenForceFail,
} from "../src/cinema-refund-exchange";
import { validateCoupleSeats, wouldLeaveOrphanSeats } from "../src/cinema-seat-rules";
import { buildSeatMap } from "../src/cinema-seats";
import { createRateLimiter } from "../src/external-rate-limit";
import { TICKET_PENDING_TTL_MS } from "../src/cinema-tickets";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c19f";
const CINEMA_AGENT_ID = "c1000000-0000-4000-8000-000000000099";
const CINEMA_ID = "a1000000-0000-4000-8000-000000000001";

const db = createDb(databaseUrl);
let frozenNow = new Date("2026-10-07T02:00:00.000Z");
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

async function createClient() {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name: `c19f-${Date.now()}-${Math.random().toString(16).slice(2)}` },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

async function pickSafePair(showtimeId: string): Promise<string[]> {
  const map = await buildSeatMap(db, showtimeId, frozenNow);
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
    rowCount: hallRow!.rowCount,
    seatsPerRow: hallRow!.seatsPerRow,
    blockedSeats: hallRow!.blockedSeats ?? [],
    couplePairs: (hallRow!.couplePairs as string[][]) ?? [],
    accessibleSeats: hallRow!.accessibleSeats ?? [],
  };
  const occupied = new Set(
    cells.filter((s) => s.status === "sold" || s.status === "held").map((s) => s.label),
  );
  const available = cells.filter((s) => s.status === "available" && s.kind !== "couple");
  for (let i = 0; i < available.length - 1; i++) {
    if (available[i]!.row !== available[i + 1]!.row) continue;
    if (available[i + 1]!.col !== available[i]!.col + 1) continue;
    const group = [available[i]!.label, available[i + 1]!.label];
    if (!validateCoupleSeats(group, meta.couplePairs).ok) continue;
    if (wouldLeaveOrphanSeats(meta, occupied, group).orphan) continue;
    return group;
  }
  throw new Error("no safe pair");
}

async function issueOrder(clientToken: string): Promise<{
  orderId: string;
  pickupCode: string;
  showtimeId: string;
  seats: string[];
}> {
  const cutoff = new Date(frozenNow.getTime() + 2 * 60 * 60 * 1000);
  const [show] = await db
    .select({ id: showtimes.id })
    .from(showtimes)
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .where(and(eq(showtimes.isOnSale, true), gt(showtimes.startsAt, cutoff)))
    .limit(1);
  expect(show).toBeTruthy();
  const seats = await pickSafePair(show!.id);
  const held = await app.inject({
    method: "POST",
    url: `/api/agents/${CINEMA_AGENT_ID}/skills/hold_seats`,
    headers: { authorization: `Bearer ${clientToken}` },
    payload: {
      showtime_id: show!.id,
      seats,
      contact_name: "退改客",
      contact_phone: "13800003333",
    },
  });
  expect(held.statusCode).toBe(201);
  const body = held.json() as { order_id: string; confirm_url: string };
  createdOrderIds.push(body.order_id);
  const token = body.confirm_url.split("/t/")[1]!;
  const confirm = await app.inject({
    method: "POST",
    url: `/api/tickets/confirm/${token}`,
    payload: { action: "confirm" },
  });
  expect(confirm.statusCode).toBe(200);
  return {
    orderId: body.order_id,
    pickupCode: (confirm.json() as { pickup_code: string }).pickup_code,
    showtimeId: show!.id,
    seats,
  };
}

describe("C19f：退票与改签", () => {
  it("确认前原座仍已售；退票确认后可选且旧码不能核销", async () => {
    const client = await createClient();
    const issued = await issueOrder(client.token);

    const req = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/request_refund`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { order_id: issued.orderId },
    });
    expect(req.statusCode).toBe(200);
    const refundBody = req.json() as { confirm_url: string };
    const actionToken = refundBody.confirm_url.split("/t/")[1]!;

    const mapBefore = await buildSeatMap(db, issued.showtimeId, frozenNow);
    for (const seat of issued.seats) {
      expect(
        (mapBefore.body.seats as Array<{ label: string; status: string }>).find(
          (s) => s.label === seat,
        )?.status,
      ).toBe("sold");
    }

    // 未确认直接「当成已退」——状态仍是 issued
    const status = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/get_ticket_status`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { order_id: issued.orderId },
    });
    expect((status.json() as { status: string }).status).toBe("issued");

    const confirm = await app.inject({
      method: "POST",
      url: `/api/tickets/confirm/${actionToken}`,
      payload: { action: "confirm" },
    });
    expect(confirm.statusCode).toBe(200);
    expect((confirm.json() as { status: string }).status).toBe("refunded");

    const mapAfter = await buildSeatMap(db, issued.showtimeId, frozenNow);
    for (const seat of issued.seats) {
      expect(
        (mapAfter.body.seats as Array<{ label: string; status: string }>).find(
          (s) => s.label === seat,
        )?.status,
      ).toBe("available");
    }

    const checkin = await checkInByPickupCode(db, CINEMA_ID, issued.pickupCode, frozenNow);
    expect([404, 409]).toContain(checkin.status);
  });

  it("查/退别人的订单 404；已核销不能退；跳过确认不生效", async () => {
    const a = await createClient();
    const b = await createClient();
    const issued = await issueOrder(a.token);

    const peek = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/request_refund`,
      headers: { authorization: `Bearer ${b.token}` },
      payload: { order_id: issued.orderId },
    });
    expect(peek.statusCode).toBe(404);

    // 核销后不能退
    const [show] = await db
      .select({ startsAt: showtimes.startsAt })
      .from(showtimes)
      .where(eq(showtimes.id, issued.showtimeId))
      .limit(1);
    const checkNow = new Date(show!.startsAt.getTime() - 10 * 60 * 1000);
    const cin = await checkInByPickupCode(db, CINEMA_ID, issued.pickupCode, checkNow);
    expect(cin.status).toBe(200);

    const refund = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/request_refund`,
      headers: { authorization: `Bearer ${a.token}` },
      payload: { order_id: issued.orderId },
    });
    expect(refund.statusCode).toBe(409);
    expect((refund.json() as { error: string }).error).toBe("already_checked_in");
  });

  it("改签确认后旧码失效新码可核销；中途失败全回退；不确认原票不变", async () => {
    const client = await createClient();
    const issued = await issueOrder(client.token);

    const cutoff = new Date(frozenNow.getTime() + 2 * 60 * 60 * 1000);
    const [other] = await db
      .select({ id: showtimes.id })
      .from(showtimes)
      .innerJoin(halls, eq(halls.id, showtimes.hallId))
      .where(
        and(
          eq(showtimes.isOnSale, true),
          gt(showtimes.startsAt, cutoff),
          ne(showtimes.id, issued.showtimeId),
        ),
      )
      .limit(1);
    expect(other).toBeTruthy();
    const newSeats = await pickSafePair(other!.id);

    const exch = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/request_exchange`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {
        order_id: issued.orderId,
        showtime_id: other!.id,
        seats: newSeats,
      },
    });
    expect(exch.statusCode).toBe(200);
    const exchBody = exch.json() as {
      confirm_url: string;
      new_order_id: string;
    };
    createdOrderIds.push(exchBody.new_order_id);
    const actionToken = exchBody.confirm_url.split("/t/")[1]!;

    // 强制失败 → 全回退
    const forced = await applyExchangeByActionTokenForceFail(db, actionToken, frozenNow);
    expect(forced.status).toBe(409);
    const [origAfterFail] = await db
      .select()
      .from(ticketOrders)
      .where(eq(ticketOrders.id, issued.orderId))
      .limit(1);
    expect(origAfterFail!.status).toBe("issued");
    expect(origAfterFail!.pickupCode).toBe(issued.pickupCode);
    const [newAfterFail] = await db
      .select()
      .from(ticketOrders)
      .where(eq(ticketOrders.id, exchBody.new_order_id))
      .limit(1);
    expect(newAfterFail!.status).toBe("pending_confirm");

    // 正常确认改签
    const confirm = await app.inject({
      method: "POST",
      url: `/api/tickets/confirm/${actionToken}`,
      payload: { action: "confirm" },
    });
    expect(confirm.statusCode).toBe(200);
    const confirmed = confirm.json() as {
      old_status: string;
      new_status: string;
      pickup_code: string;
      new_order_id: string;
    };
    expect(confirmed.old_status).toBe("refunded");
    expect(confirmed.new_status).toBe("issued");

    const [show] = await db
      .select({ startsAt: showtimes.startsAt })
      .from(showtimes)
      .where(eq(showtimes.id, other!.id))
      .limit(1);
    const checkNow = new Date(show!.startsAt.getTime() - 10 * 60 * 1000);
    const oldCheck = await checkInByPickupCode(db, CINEMA_ID, issued.pickupCode, checkNow);
    expect([404, 409]).toContain(oldCheck.status);
    const newCheck = await checkInByPickupCode(db, CINEMA_ID, confirmed.pickup_code, checkNow);
    expect(newCheck.status).toBe(200);

    // 不确认：新锁到期释放
    const issued2 = await issueOrder(client.token);
    const [other2] = await db
      .select({ id: showtimes.id })
      .from(showtimes)
      .innerJoin(halls, eq(halls.id, showtimes.hallId))
      .where(
        and(
          eq(showtimes.isOnSale, true),
          gt(showtimes.startsAt, cutoff),
          ne(showtimes.id, issued2.showtimeId),
        ),
      )
      .limit(1);
    const newSeats2 = await pickSafePair(other2!.id);
    const exch2 = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/request_exchange`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {
        order_id: issued2.orderId,
        showtime_id: other2!.id,
        seats: newSeats2,
      },
    });
    expect(exch2.statusCode).toBe(200);
    const exch2Body = exch2.json() as { new_order_id: string };
    createdOrderIds.push(exch2Body.new_order_id);

    frozenNow = new Date(frozenNow.getTime() + TICKET_PENDING_TTL_MS + 1000);
    await buildSeatMap(db, other2!.id, frozenNow); // 触发懒过期
    const [newExpired] = await db
      .select()
      .from(ticketOrders)
      .where(eq(ticketOrders.id, exch2Body.new_order_id))
      .limit(1);
    expect(newExpired!.status).toBe("expired");
    const [origOk] = await db
      .select()
      .from(ticketOrders)
      .where(eq(ticketOrders.id, issued2.orderId))
      .limit(1);
    expect(origOk!.status).toBe("issued");
    expect(origOk!.pendingAction).toBeNull();
    frozenNow = new Date("2026-10-07T02:00:00.000Z");
  });
});
