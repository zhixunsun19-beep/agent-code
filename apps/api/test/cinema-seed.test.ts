import path from "node:path";

import { agents, cinemas, createDb, films, halls, showtimes } from "@agent-code/db";
import { eq, sql } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const CINEMA_AGENT_ID = "c1000000-0000-4000-8000-000000000099";
const RESTAURANT_AGENT_ID = "c0000000-0000-4000-8000-000000000099";

const db = createDb(databaseUrl);
const app = buildApp({
  logger: false,
  db,
  adminToken: "test-admin-token-c18b",
  apiBaseUrl: "http://localhost:4000",
});

afterAll(async () => {
  await db.$client.end();
  await app.close();
});

describe("C18b：影院种子与入口", () => {
  it("种子含示例影城、厅、虚构影片、场次，且影院 Agent 类型正确", async () => {
    const [cinema] = await db.select().from(cinemas).limit(1);
    expect(cinema?.name).toContain("演示用");

    const hallCount = await db.select({ value: sql<number>`count(*)::int` }).from(halls);
    expect(hallCount[0]?.value).toBeGreaterThanOrEqual(2);

    const filmRows = await db.select().from(films);
    expect(filmRows.length).toBeGreaterThanOrEqual(3);
    expect(filmRows.every((f) => !/流浪地球|阿凡达|好莱坞/.test(f.title))).toBe(true);

    const showCount = await db.select({ value: sql<number>`count(*)::int` }).from(showtimes);
    expect(showCount[0]?.value).toBeGreaterThanOrEqual(12);

    const [cinemaAgent] = await db
      .select()
      .from(agents)
      .where(eq(agents.id, CINEMA_AGENT_ID))
      .limit(1);
    expect(cinemaAgent?.kind).toBe("venue");
    expect(cinemaAgent?.businessType).toBe("cinema");
    expect(cinemaAgent?.cinemaId).toBeTruthy();
    expect(cinemaAgent?.restaurantId).toBeNull();
  });

  it("入口列表同时出现餐厅和影院两个 Agent，类型正确", async () => {
    const response = await app.inject({ method: "GET", url: "/.well-known/agent.json" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      agents: Array<{ name: string; card: string; business_type: string }>;
    };
    const restaurant = body.agents.find((a) => a.card.includes(RESTAURANT_AGENT_ID));
    const cinema = body.agents.find((a) => a.card.includes(CINEMA_AGENT_ID));
    expect(restaurant?.business_type).toBe("restaurant");
    expect(cinema?.business_type).toBe("cinema");
  });

  it("影院 Card 可读取且标注演示用", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/agents/${CINEMA_AGENT_ID}/card`,
    });
    expect(response.statusCode).toBe(200);
    const card = response.json() as {
      business_type: string;
      description: string;
      hall_count: number;
    };
    expect(card.business_type).toBe("cinema");
    expect(card.description).toContain("演示用");
    expect(card.hall_count).toBe(2);
  });
});
