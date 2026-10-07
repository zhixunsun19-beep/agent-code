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
import { buildSeatMap } from "../src/cinema-seats";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c18e";
const CINEMA_AGENT_ID = "c1000000-0000-4000-8000-000000000099";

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
    payload: { name: `c18e-admin-${Date.now()}` },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

async function pickFutureShowtime(): Promise<string> {
  // 旧测试改输入：挑北京 12–18 点普通时段，避免早场/黄金加价影响其它用例抢座
  const rows = await db
    .select({ id: showtimes.id, startsAt: showtimes.startsAt })
    .from(showtimes)
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .where(and(eq(showtimes.isOnSale, true), gt(showtimes.startsAt, frozenNow)));
  const normal = rows.find((s) => {
    const hour = new Date(s.startsAt.getTime() + 8 * 60 * 60 * 1000).getUTCHours();
    return hour >= 12 && hour < 18;
  });
  const show = normal ?? rows[0];
  expect(show).toBeTruthy();
  return show!.id;
}

async function pickAvailableSeat(showtimeId: string): Promise<string> {
  // 旧测试改输入：挑不拆情侣、不留孤座的单座
  const { validateCoupleSeats, wouldLeaveOrphanSeats } = await import("../src/cinema-seat-rules");
  const map = await buildSeatMap(db, showtimeId, frozenNow);
  expect(map.status).toBe(200);
  const cells = map.body.seats as Array<{ label: string; status: string; kind?: string }>;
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
  const seat = cells.find((s) => {
    if (s.status !== "available") return false;
    if (s.kind === "couple") return false;
    if (!validateCoupleSeats([s.label], meta.couplePairs).ok) return false;
    if (wouldLeaveOrphanSeats(meta, occupied, [s.label]).orphan) return false;
    return true;
  });
  expect(seat).toBeTruthy();
  return seat!.label;
}

describe("C18e：后台影院 API", () => {
  it("无 token → 401", async () => {
    const shows = await app.inject({ method: "GET", url: "/api/admin/cinema/showtimes" });
    expect(shows.statusCode).toBe(401);

    const orders = await app.inject({ method: "GET", url: "/api/admin/cinema/ticket-orders" });
    expect(orders.statusCode).toBe(401);

    const cancel = await app.inject({
      method: "POST",
      url: "/api/admin/cinema/ticket-orders/00000000-0000-4000-8000-000000000001/cancel",
    });
    expect(cancel.statusCode).toBe(401);
  });

  it("商家取消已出票 → 座位重新 available", async () => {
    const client = await createClient();
    const showtimeId = await pickFutureShowtime();
    const seat = await pickAvailableSeat(showtimeId);

    const held = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/hold_seats`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {
        showtime_id: showtimeId,
        seats: [seat],
        contact_name: "后台取消",
        contact_phone: "13811112222",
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
    expect((confirm.json() as { status: string }).status).toBe("issued");

    const mapSold = await buildSeatMap(db, showtimeId, frozenNow);
    expect(
      (mapSold.body.seats as Array<{ label: string; status: string }>).find((s) => s.label === seat)
        ?.status,
    ).toBe("sold");

    const cancel = await app.inject({
      method: "POST",
      url: `/api/admin/cinema/ticket-orders/${body.order_id}/cancel`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    expect(cancel.statusCode).toBe(200);
    expect((cancel.json() as { status: string }).status).toBe("cancelled");

    const mapFree = await buildSeatMap(db, showtimeId, frozenNow);
    expect(
      (mapFree.body.seats as Array<{ label: string; status: string }>).find((s) => s.label === seat)
        ?.status,
    ).toBe("available");

    // 旧测试改输入：按场次开场日（UTC+8）查列表，避免硬编码日期与种子日错位
    const [showMeta] = await db
      .select({ startsAt: showtimes.startsAt })
      .from(showtimes)
      .where(eq(showtimes.id, showtimeId))
      .limit(1);
    const shifted = new Date(showMeta!.startsAt.getTime() + 8 * 60 * 60 * 1000);
    const ymd = `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;

    const list = await app.inject({
      method: "GET",
      url: `/api/admin/cinema/ticket-orders?date=${ymd}`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    expect(list.statusCode).toBe(200);
    const orders = (list.json() as { ticket_orders: Array<{ id: string; contact_phone: string }> })
      .ticket_orders;
    const row = orders.find((o) => o.id === body.order_id);
    expect(row).toBeTruthy();
    expect(row!.contact_phone).toMatch(/138\*\*\*\*2222/);
  });
});
