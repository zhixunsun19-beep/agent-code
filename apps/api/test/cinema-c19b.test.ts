import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
  externalCalls,
  externalClients,
  films,
  showtimes,
  ticketOrders,
} from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { computeHallOccupiedUntil, computeShowEndsAt } from "../src/cinema-schedule";
import { buildSeatMap } from "../src/cinema-seats";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c19b";
const CINEMA_AGENT_ID = "c1000000-0000-4000-8000-000000000099";
const HALL_NO_IMAX = "b1000000-0000-4000-8000-000000000002";
const HALL_IMAX = "b1000000-0000-4000-8000-000000000001";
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
const createdFilmIds: string[] = [];

afterAll(async () => {
  for (const id of createdOrderIds) {
    await db.delete(ticketOrders).where(eq(ticketOrders.id, id));
  }
  for (const id of createdShowtimeIds) {
    await db.delete(showtimes).where(eq(showtimes.id, id));
  }
  for (const id of createdFilmIds) {
    await db.delete(films).where(eq(films.id, id));
  }
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

async function admin(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  payload?: Record<string, unknown>,
) {
  return app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    ...(payload !== undefined ? { payload } : {}),
  });
}

async function createClient() {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name: `c19b-${Date.now()}-${Math.random().toString(16).slice(2)}` },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

describe("C19b：商家排片后台", () => {
  it("无 token → 401", async () => {
    const res = await app.inject({ method: "POST", url: "/api/admin/cinema/showtimes", payload: {} });
    expect(res.statusCode).toBe(401);
    const filmsRes = await app.inject({ method: "GET", url: "/api/admin/cinema/films" });
    expect(filmsRes.statusCode).toBe(401);
  });

  it("不支持 IMAX 的厅排 IMAX → 400；支持厅可排，散场=开场+广告+片长", async () => {
    const starts = "2026-10-20T04:00:00.000Z"; // 北京 12:00
    const bad = await admin("POST", "/api/admin/cinema/showtimes", {
      film_id: FILM_ID,
      hall_id: HALL_NO_IMAX,
      starts_at: starts,
      price_cents: 5000,
      language: "mandarin",
      format: "IMAX",
    });
    expect(bad.statusCode).toBe(400);
    expect((bad.json() as { error: string }).error).toBe("format_not_supported");

    const ok = await admin("POST", "/api/admin/cinema/showtimes", {
      film_id: FILM_ID,
      hall_id: HALL_IMAX,
      starts_at: starts,
      price_cents: 5000,
      language: "mandarin",
      format: "IMAX",
    });
    expect(ok.statusCode).toBe(201);
    const body = ok.json() as { id: string; ends_at: string; starts_at: string };
    createdShowtimeIds.push(body.id);
    const [film] = await db.select().from(films).where(eq(films.id, FILM_ID)).limit(1);
    const expected = computeShowEndsAt(new Date(body.starts_at), film!.durationMinutes, 15);
    expect(body.ends_at).toBe(expected.toISOString());

    // cleanup for later conflict tests
    await admin("DELETE", `/api/admin/cinema/showtimes/${body.id}`);
    createdShowtimeIds.pop();
  });

  it("撞场 409（含清场边界）；首尾相接允许", async () => {
    // 片长 108，广告 15，清场 15 → 占用 138 分钟
    const startA = new Date("2026-10-21T02:00:00.000Z");
    const a = await admin("POST", "/api/admin/cinema/showtimes", {
      film_id: FILM_ID,
      hall_id: HALL_IMAX,
      starts_at: startA.toISOString(),
      price_cents: 4000,
      language: "mandarin",
      format: "2D",
    });
    expect(a.statusCode).toBe(201);
    const aBody = a.json() as { id: string };
    createdShowtimeIds.push(aBody.id);

    const [film] = await db.select().from(films).where(eq(films.id, FILM_ID)).limit(1);
    const occupiedUntil = computeHallOccupiedUntil(startA, film!.durationMinutes, {
      trailerMinutes: 15,
      cleanupMinutes: 15,
    });

    // 重叠 1 分钟 → 409
    const overlapStart = new Date(occupiedUntil.getTime() - 60_000);
    const conflict = await admin("POST", "/api/admin/cinema/showtimes", {
      film_id: FILM_ID,
      hall_id: HALL_IMAX,
      starts_at: overlapStart.toISOString(),
      price_cents: 4000,
      language: "mandarin",
      format: "2D",
    });
    expect(conflict.statusCode).toBe(409);
    expect((conflict.json() as { error: string }).error).toBe("showtime_conflict");
    expect((conflict.json() as { conflict_showtime_id: string }).conflict_showtime_id).toBe(
      aBody.id,
    );

    // 首尾相接 → 允许
    const touch = await admin("POST", "/api/admin/cinema/showtimes", {
      film_id: FILM_ID,
      hall_id: HALL_IMAX,
      starts_at: occupiedUntil.toISOString(),
      price_cents: 4000,
      language: "original",
      format: "2D",
    });
    expect(touch.statusCode).toBe(201);
    createdShowtimeIds.push((touch.json() as { id: string }).id);
  });

  it("并发排同厅重叠场次只成一个", async () => {
    const starts = "2026-10-22T06:00:00.000Z";
    const payload = {
      film_id: FILM_ID,
      hall_id: HALL_NO_IMAX,
      starts_at: starts,
      price_cents: 3800,
      language: "mandarin" as const,
      format: "2D" as const,
    };
    const [r1, r2] = await Promise.all([
      admin("POST", "/api/admin/cinema/showtimes", payload),
      admin("POST", "/api/admin/cinema/showtimes", payload),
    ]);
    const codes = [r1.statusCode, r2.statusCode].sort();
    expect(codes).toEqual([201, 409]);
    const winner = r1.statusCode === 201 ? r1 : r2;
    createdShowtimeIds.push((winner.json() as { id: string }).id);
  });

  it("有票场次不能改时间；可停售；停售后外部查不到", async () => {
    const client = await createClient();
    const create = await admin("POST", "/api/admin/cinema/showtimes", {
      film_id: FILM_ID,
      hall_id: HALL_IMAX,
      starts_at: "2026-10-23T08:00:00.000Z",
      price_cents: 4500,
      language: "mandarin",
      format: "2D",
    });
    expect(create.statusCode).toBe(201);
    const showId = (create.json() as { id: string }).id;
    createdShowtimeIds.push(showId);

    const map = await buildSeatMap(db, showId, frozenNow);
    const seat = (map.body.seats as Array<{ label: string; status: string }>).find(
      (s) => s.status === "available",
    )!.label;

    const held = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/hold_seats`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {
        showtime_id: showId,
        seats: [seat],
        contact_name: "有票",
        contact_phone: "13900001111",
      },
    });
    expect(held.statusCode).toBe(201);
    createdOrderIds.push((held.json() as { order_id: string }).order_id);

    const patch = await admin("PATCH", `/api/admin/cinema/showtimes/${showId}`, {
      starts_at: "2026-10-23T10:00:00.000Z",
    });
    expect(patch.statusCode).toBe(409);
    expect((patch.json() as { error: string }).error).toBe("showtime_has_tickets");

    const stop = await admin("POST", `/api/admin/cinema/showtimes/${showId}/stop-sale`);
    expect(stop.statusCode).toBe(200);

    const ymd = "2026-10-23";
    const listed = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/list_showtimes`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { date: ymd },
    });
    expect(listed.statusCode).toBe(200);
    const shows = (listed.json() as { showtimes: Array<{ id: string }> }).showtimes;
    expect(shows.some((s) => s.id === showId)).toBe(false);
  });

  it("下架影片后外部查不到其场次", async () => {
    const client = await createClient();
    const filmRes = await admin("POST", "/api/admin/cinema/films", {
      title: "测试下架片（虚构）",
      duration_minutes: 90,
      rating_note: "演示分级",
      genre_tags: ["测试"],
    });
    expect(filmRes.statusCode).toBe(201);
    const filmId = (filmRes.json() as { id: string }).id;
    createdFilmIds.push(filmId);

    const showRes = await admin("POST", "/api/admin/cinema/showtimes", {
      film_id: filmId,
      hall_id: HALL_NO_IMAX,
      starts_at: "2026-10-24T05:00:00.000Z",
      price_cents: 3000,
      language: "mandarin",
      format: "2D",
    });
    expect(showRes.statusCode).toBe(201);
    const showId = (showRes.json() as { id: string }).id;
    createdShowtimeIds.push(showId);

    const before = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/list_showtimes`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { date: "2026-10-24" },
    });
    expect(
      (before.json() as { showtimes: Array<{ id: string }> }).showtimes.some((s) => s.id === showId),
    ).toBe(true);

    const delist = await admin("POST", `/api/admin/cinema/films/${filmId}/delist`);
    expect(delist.statusCode).toBe(200);
    expect((delist.json() as { is_showing: boolean }).is_showing).toBe(false);

    const after = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/list_showtimes`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { date: "2026-10-24" },
    });
    expect(
      (after.json() as { showtimes: Array<{ id: string }> }).showtimes.some((s) => s.id === showId),
    ).toBe(false);

    const filmsList = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/list_films`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {},
    });
    expect(
      (filmsList.json() as { films: Array<{ id: string }> }).films.some((f) => f.id === filmId),
    ).toBe(false);
  });
});
