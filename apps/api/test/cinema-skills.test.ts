import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
  externalCalls,
  externalClients,
  films,
  showtimes,
} from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { beijingYmd } from "../src/beijing-time";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c18c";
const CINEMA_AGENT_ID = "c1000000-0000-4000-8000-000000000099";
const RESTAURANT_AGENT_ID = "c0000000-0000-4000-8000-000000000099";

const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const frozenNow = new Date("2026-10-07T02:00:00.000Z"); // 北京 10:00，种子上午场可能已过/未过

const app = buildApp({
  logger: false,
  db,
  chatModel: fake,
  adminToken: ADMIN_TOKEN,
  apiBaseUrl: "http://localhost:4000",
  externalRateLimiter: createRateLimiter({ limit: 2000 }),
  externalNow: () => frozenNow,
});

const createdClientIds: string[] = [];

async function createClient(allowedSkills?: string[]): Promise<{ id: string; token: string }> {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: {
      name: `c18c-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      allowedSkills,
    },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

async function skill(
  token: string,
  name: string,
  payload: Record<string, unknown> = {},
  agentId = CINEMA_AGENT_ID,
) {
  return app.inject({
    method: "POST",
    url: `/api/agents/${agentId}/skills/${name}`,
    headers: { authorization: `Bearer ${token}` },
    payload,
  });
}

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

describe("C18c：影院只读能力", () => {
  it("get_cinema_info / list_films 正常；下架影片不出现", async () => {
    const client = await createClient();
    const info = await skill(client.token, "get_cinema_info");
    expect(info.statusCode).toBe(200);
    const infoBody = info.json() as { name: string; hall_count: number; demo: boolean };
    expect(infoBody.name).toContain("演示用");
    expect(infoBody.hall_count).toBe(2);
    expect(infoBody.demo).toBe(true);

    // 临时下架一部片
    const [anyFilm] = await db.select({ id: films.id }).from(films).limit(1);
    expect(anyFilm).toBeTruthy();
    await db.update(films).set({ isShowing: false }).where(eq(films.id, anyFilm!.id));

    const listed = await skill(client.token, "list_films");
    expect(listed.statusCode).toBe(200);
    const body = listed.json() as { films: Array<{ id: string }> };
    expect(body.films.some((f) => f.id === anyFilm!.id)).toBe(false);

    await db.update(films).set({ isShowing: true }).where(eq(films.id, anyFilm!.id));
  });

  it("list_showtimes：已开场不出现；剩余座位数 = 座位图可选数", async () => {
    const client = await createClient();
    const ymd = beijingYmd(frozenNow);
    const response = await skill(client.token, "list_showtimes", { date: ymd });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      showtimes: Array<{ id: string; starts_at: string; remaining_seats: number }>;
    };
    expect(body.showtimes.every((s) => new Date(s.starts_at).getTime() > frozenNow.getTime())).toBe(
      true,
    );
    expect(body.showtimes.length).toBeGreaterThan(0);

    const first = body.showtimes[0]!;
    const map = await skill(client.token, "get_seat_map", { showtime_id: first.id });
    expect(map.statusCode).toBe(200);
    const mapBody = map.json() as {
      available_count: number;
      seats: Array<{ status: string }>;
    };
    const available = mapBody.seats.filter((s) => s.status === "available").length;
    expect(mapBody.available_count).toBe(available);
    expect(first.remaining_seats).toBe(available);
  });

  it("ask：假模型试图锁座被拒并记日志", async () => {
    const client = await createClient(["ask"]);
    fake.script([
      { toolCalls: [{ name: "hold_seats", arguments: { showtime_id: "x", seats: ["A1"] } }] },
      { content: "我只能帮你查场次，不能直接锁座。" },
    ]);

    const response = await skill(client.token, "ask", { question: "帮我锁两个座" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      answer: string;
      rejected_tools: Array<{ name: string; status: string }>;
    };
    expect(body.rejected_tools.some((r) => r.name === "hold_seats")).toBe(true);
    expect(body.rejected_tools.some((r) => r.status === "rejected_not_allowed")).toBe(true);
  });

  it("用餐厅能力名调影院 Agent → 404", async () => {
    const client = await createClient(["get_menu", "get_cinema_info"]);
    const response = await skill(client.token, "get_menu");
    expect(response.statusCode).toBe(404);

    const logs = await db
      .select()
      .from(externalCalls)
      .where(eq(externalCalls.clientId, client.id));
    expect(logs.some((l) => l.skill === "get_menu" && l.rejectReason === "skill_not_found")).toBe(
      true,
    );
  });

  it("用影院能力名调餐厅 Agent → 404", async () => {
    const client = await createClient(["get_cinema_info", "get_restaurant_info"]);
    const response = await skill(client.token, "get_cinema_info", {}, RESTAURANT_AGENT_ID);
    expect(response.statusCode).toBe(404);
  });
});
