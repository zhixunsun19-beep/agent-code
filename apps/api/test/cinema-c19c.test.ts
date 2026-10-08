import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  cinemas,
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
import { DEMO_PRICING_CONFIG, parsePricingConfig } from "../src/cinema-pricing";
import { validateCoupleSeats, wouldLeaveOrphanSeats } from "../src/cinema-seat-rules";
import { buildSeatMap } from "../src/cinema-seats";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c19c";
const CINEMA_AGENT_ID = "c1000000-0000-4000-8000-000000000099";
const CINEMA_ID = "a1000000-0000-4000-8000-000000000001";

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
let savedPricing: unknown = null;

afterAll(async () => {
  if (savedPricing !== null) {
    await db
      .update(cinemas)
      .set({ pricingConfig: savedPricing as Record<string, unknown> })
      .where(eq(cinemas.id, CINEMA_ID));
  }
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
    payload: { name: `c19c-${Date.now()}-${Math.random().toString(16).slice(2)}` },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

async function pickNormalShowtime() {
  const rows = await db
    .select({
      id: showtimes.id,
      priceCents: showtimes.priceCents,
      startsAt: showtimes.startsAt,
    })
    .from(showtimes)
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .where(and(eq(showtimes.isOnSale, true), gt(showtimes.startsAt, frozenNow)));
  const normal = rows.find((s) => {
    const hour = new Date(s.startsAt.getTime() + 8 * 60 * 60 * 1000).getUTCHours();
    return hour >= 12 && hour < 18;
  });
  expect(normal).toBeTruthy();
  return normal!;
}

/** 旧测试改输入：挑不拆情侣、不留孤座的单座（与 admin-cinema 一致） */
async function pickAvailableSeat(showtimeId: string): Promise<string> {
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

describe("C19c：hold_seats 票种与改规则", () => {
  it("不带票种按普通票；未知票种 400；外部塞价格被忽略", async () => {
    const client = await createClient();
    const show = await pickNormalShowtime();
    const map = await buildSeatMap(db, show.id, frozenNow);
    const seats = (map.body.seats as Array<{ label: string; status: string }>)
      .filter((s) => s.status === "available")
      .map((s) => s.label)
      .slice(0, 2);
    expect(seats.length).toBe(2);

    const held = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/hold_seats`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {
        showtime_id: show.id,
        seats,
        contact_name: "定价",
        contact_phone: "13800000001",
        total_cents: 1,
        price_cents: 1,
      },
    });
    expect(held.statusCode).toBe(201);
    const body = held.json() as {
      order_id: string;
      total_cents: number;
      line_items: Array<{ ticket_type: string; unit_price_cents: number }>;
    };
    createdOrderIds.push(body.order_id);
    expect(body.line_items.every((i) => i.ticket_type === "adult")).toBe(true);
    expect(body.total_cents).toBe(2 * show.priceCents);
    expect(body.total_cents).not.toBe(1);

    const bad = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/hold_seats`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {
        showtime_id: show.id,
        seats: [seats[0]],
        ticket_types: ["vip"],
        contact_name: "定价",
        contact_phone: "13800000001",
      },
    });
    expect(bad.statusCode).toBe(400);
    expect((bad.json() as { error: string }).error).toBe("unknown_ticket_type");
  });

  it("改规则不影响已出票订单价格", async () => {
    const client = await createClient();
    const show = await pickNormalShowtime();
    const seat = await pickAvailableSeat(show.id);

    const held = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/hold_seats`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {
        showtime_id: show.id,
        seats: [seat],
        ticket_types: ["student"],
        contact_name: "学生",
        contact_phone: "13800000002",
      },
    });
    expect(held.statusCode).toBe(201);
    const body = held.json() as {
      order_id: string;
      confirm_url: string;
      total_cents: number;
      line_items: Array<{ unit_price_cents: number }>;
    };
    createdOrderIds.push(body.order_id);
    const lockedTotal = body.total_cents;
    expect(body.line_items[0]!.unit_price_cents).toBe(Math.round((show.priceCents * 80) / 100));

    const token = body.confirm_url.split("/t/")[1]!;
    const confirm = await app.inject({
      method: "POST",
      url: `/api/tickets/confirm/${token}`,
      payload: { action: "confirm" },
    });
    expect(confirm.statusCode).toBe(200);

    const [before] = await db.select().from(cinemas).where(eq(cinemas.id, CINEMA_ID)).limit(1);
    savedPricing = before!.pricingConfig;

    const newPricing = {
      ...DEMO_PRICING_CONFIG,
      ticket_types: {
        adult: { mode: "base" as const },
        student: { mode: "discount_percent" as const, value: 50 },
        child: { mode: "fixed" as const, value: 1000 },
      },
    };
    const put = await app.inject({
      method: "PUT",
      url: "/api/admin/cinema/pricing",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { pricing: newPricing },
    });
    expect(put.statusCode).toBe(200);

    const [order] = await db
      .select()
      .from(ticketOrders)
      .where(eq(ticketOrders.id, body.order_id))
      .limit(1);
    expect(order!.totalCents).toBe(lockedTotal);
    expect(order!.lineItems?.[0]?.unit_price_cents).toBe(lockedTotal);

    // 恢复
    await db
      .update(cinemas)
      .set({ pricingConfig: parsePricingConfig(savedPricing) })
      .where(eq(cinemas.id, CINEMA_ID));
    savedPricing = null;
  });

  it("list_showtimes 返回各票种价格", async () => {
    const client = await createClient();
    const response = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/list_showtimes`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { date: "2026-10-07" },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      showtimes: Array<{ prices_by_ticket_type: Record<string, number> }>;
    };
    expect(body.showtimes.length).toBeGreaterThan(0);
    for (const s of body.showtimes) {
      expect(s.prices_by_ticket_type.adult).toBeGreaterThanOrEqual(0);
      expect(s.prices_by_ticket_type.student).toBeGreaterThanOrEqual(0);
      expect(s.prices_by_ticket_type.child).toBeGreaterThanOrEqual(0);
    }
  });
});
