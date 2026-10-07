import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
  externalCalls,
  externalClients,
  films,
  halls,
  showtimes,
} from "@agent-code/db";
import { and, eq, gt } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { beijingYmd } from "../src/beijing-time";
import { computeShowEndsAt, DEFAULT_TRAILER_MINUTES } from "../src/cinema-schedule";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c19a";
const CINEMA_AGENT_ID = "c1000000-0000-4000-8000-000000000099";

const db = createDb(databaseUrl);
const frozenNow = new Date("2026-10-07T02:00:00.000Z");
const app = buildApp({
  logger: false,
  db,
  chatModel: createFakeChatModel(),
  adminToken: ADMIN_TOKEN,
  apiBaseUrl: "http://localhost:4000",
  externalRateLimiter: createRateLimiter({ limit: 2000 }),
  externalNow: () => frozenNow,
});

const createdClientIds: string[] = [];

async function createClient(): Promise<{ id: string; token: string }> {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name: `c19a-${Date.now()}-${Math.random().toString(16).slice(2)}` },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

describe("C19a：版本 / 分级 / 散场", () => {
  it("list_films / list_showtimes 返回分级；散场含广告时长", async () => {
    const client = await createClient();
    const filmsRes = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/list_films`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {},
    });
    expect(filmsRes.statusCode).toBe(200);
    const filmsBody = filmsRes.json() as {
      films: Array<{ rating_note: string }>;
    };
    expect(filmsBody.films.length).toBeGreaterThan(0);
    expect(filmsBody.films.every((f) => typeof f.rating_note === "string")).toBe(true);

    const ymd = beijingYmd(frozenNow);
    const showsRes = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/list_showtimes`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { date: ymd },
    });
    expect(showsRes.statusCode).toBe(200);
    const showsBody = showsRes.json() as {
      showtimes: Array<{
        id: string;
        starts_at: string;
        ends_at: string;
        rating_note: string;
        language: string;
        format: string;
      }>;
    };
    expect(showsBody.showtimes.length).toBeGreaterThan(0);
    for (const show of showsBody.showtimes) {
      expect(typeof show.rating_note).toBe("string");
      expect(["mandarin", "original"]).toContain(show.language);
      expect(["2D", "3D", "IMAX"]).toContain(show.format);
    }

    const first = showsBody.showtimes[0]!;
    const [joined] = await db
      .select({
        startsAt: showtimes.startsAt,
        durationMinutes: films.durationMinutes,
      })
      .from(showtimes)
      .innerJoin(films, eq(films.id, showtimes.filmId))
      .where(eq(showtimes.id, first.id))
      .limit(1);
    expect(joined).toBeTruthy();
    const expectedEnds = computeShowEndsAt(
      joined!.startsAt,
      joined!.durationMinutes,
      DEFAULT_TRAILER_MINUTES,
    );
    expect(first.ends_at).toBe(expectedEnds.toISOString());
  });

  it("list_showtimes 可按语言 / 规格筛选", async () => {
    const client = await createClient();
    const ymd = beijingYmd(frozenNow);

    const [anyFuture] = await db
      .select({ id: showtimes.id, language: showtimes.language, format: showtimes.format })
      .from(showtimes)
      .where(and(eq(showtimes.isOnSale, true), gt(showtimes.startsAt, frozenNow)))
      .limit(1);
    expect(anyFuture).toBeTruthy();

    const byLang = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/list_showtimes`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { date: ymd, language: anyFuture!.language },
    });
    expect(byLang.statusCode).toBe(200);
    const langBody = byLang.json() as { showtimes: Array<{ language: string }> };
    expect(langBody.showtimes.every((s) => s.language === anyFuture!.language)).toBe(true);

    const byFormat = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/list_showtimes`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { date: ymd, format: anyFuture!.format },
    });
    expect(byFormat.statusCode).toBe(200);
    const formatBody = byFormat.json() as { showtimes: Array<{ format: string }> };
    expect(formatBody.showtimes.every((s) => s.format === anyFuture!.format)).toBe(true);

    const bad = await app.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/list_showtimes`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { date: ymd, format: "4D" },
    });
    expect(bad.statusCode).toBe(400);
  });

  it("种子：1 号厅支持 IMAX，2 号厅不支持", async () => {
    const rows = await db.select().from(halls);
    const one = rows.find((h) => h.name.includes("1"));
    const two = rows.find((h) => h.name.includes("2"));
    expect(one?.supportedFormats).toContain("IMAX");
    expect(two?.supportedFormats).not.toContain("IMAX");
    expect(two?.supportedFormats).toEqual(expect.arrayContaining(["2D", "3D"]));
  });
});
