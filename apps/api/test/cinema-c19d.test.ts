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
import { and, eq, gt, sql } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { buildSeatMap } from "../src/cinema-seats";
import { createRateLimiter } from "../src/external-rate-limit";
import { pickTwoAdjacentAvailable } from "../../../scripts/demo-cinema";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c19d";
const CINEMA_AGENT_ID = "c1000000-0000-4000-8000-000000000099";
const HALL_ONE = "b1000000-0000-4000-8000-000000000001";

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
    payload: { name: `c19d-${Date.now()}-${Math.random().toString(16).slice(2)}` },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

async function pickFarShowtime(): Promise<string> {
  // 开场至少 2 小时后，避开停售窗口
  const cutoff = new Date(frozenNow.getTime() + 2 * 60 * 60 * 1000);
  const [show] = await db
    .select({ id: showtimes.id })
    .from(showtimes)
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .where(
      and(
        eq(showtimes.isOnSale, true),
        eq(halls.id, HALL_ONE),
        gt(showtimes.startsAt, cutoff),
      ),
    )
    .limit(1);
  expect(show).toBeTruthy();
  return show!.id;
}

describe("C19d：选座集成", () => {
  it("座位图含 kind；情侣拆开 400；脚本挑座合规", async () => {
    const client = await createClient();
    const showtimeId = await pickFarShowtime();
    const map = await buildSeatMap(db, showtimeId, frozenNow);
    expect(map.status).toBe(200);
    const seats = map.body.seats as Array<{
      label: string;
      status: string;
      kind: string;
      row: string;
      col: number;
    }>;
    expect(seats.some((s) => s.kind === "couple")).toBe(true);
    expect(seats.some((s) => s.kind === "accessible")).toBe(true);

    const couple = seats.find((s) => s.kind === "couple" && s.status === "available");
    expect(couple).toBeTruthy();
    const half = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/hold_seats`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {
        showtime_id: showtimeId,
        seats: [couple!.label],
        contact_name: "拆情侣",
        contact_phone: "13800001111",
      },
    });
    expect(half.statusCode).toBe(400);
    expect((half.json() as { error: string }).error).toBe("couple_seat_must_pair");

    const pair = pickTwoAdjacentAvailable(seats);
    expect(pair).toBeTruthy();
    const held = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/hold_seats`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {
        showtime_id: showtimeId,
        seats: pair!,
        contact_name: "合规",
        contact_phone: "13800001112",
      },
    });
    expect(held.statusCode).toBe(201);
    createdOrderIds.push((held.json() as { order_id: string }).order_id);
  });

  it("停售后锁座被拒", async () => {
    const client = await createClient();
    const [show] = await db
      .select({ id: showtimes.id, startsAt: showtimes.startsAt })
      .from(showtimes)
      .innerJoin(halls, eq(halls.id, showtimes.hallId))
      .where(and(eq(showtimes.isOnSale, true), gt(showtimes.startsAt, frozenNow)))
      .orderBy(sql`${showtimes.startsAt} asc`)
      .limit(1);
    expect(show).toBeTruthy();

    // 把「现在」拨到开场前 10 分钟（默认停售 15 分钟）
    frozenNow = new Date(show!.startsAt.getTime() - 10 * 60 * 1000);
    const map = await buildSeatMap(db, show!.id, frozenNow);
    const seat = (map.body.seats as Array<{ label: string; status: string; kind: string }>).find(
      (s) => s.status === "available" && s.kind === "standard",
    );
    expect(seat).toBeTruthy();

    const held = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/hold_seats`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {
        showtime_id: show!.id,
        seats: [seat!.label],
        contact_name: "停售",
        contact_phone: "13800001113",
      },
    });
    expect(held.statusCode).toBe(400);
    expect((held.json() as { error: string }).error).toBe("stop_sale");

    frozenNow = new Date("2026-10-07T02:00:00.000Z");
  });
});
