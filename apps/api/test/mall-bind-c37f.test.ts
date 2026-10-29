/**
 * C37f：3002/3003 转发目标跟 GET /api/mall/active 走。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { DEFAULT_ACTIVE_MALL_ID } from "../src/active-mall";
import { buildApp } from "../src/app";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const db = createDb(databaseUrl);
const app = buildApp({
  logger: false,
  db,
  chatModel: createFakeChatModel(),
  adminToken: "test-admin-c37f",
  apiBaseUrl: "http://localhost:4000",
});

afterAll(async () => {
  await db.$client.end();
  await app.close();
});

describe("C37f：启用商场公开档案", () => {
  it("GET /api/mall/active 给出商场名与导览 Agent，个人 Card 同一家", async () => {
    const active = await app.inject({ method: "GET", url: "/api/mall/active" });
    expect(active.statusCode).toBe(200);
    const mall = (active.json() as { mall: { id: string; name: string; agent_id: string } }).mall;
    expect(mall.id).toBe(DEFAULT_ACTIVE_MALL_ID);
    expect(mall.name).not.toMatch(/华新/);
    const card = await app.inject({ method: "GET", url: "/.well-known/agent-card.json" });
    expect(card.statusCode).toBe(200);
    const body = card.json() as { name: string; message_send_url: string };
    expect(body.name).toContain(mall.name);
    expect(body.message_send_url).toContain(mall.agent_id);
  });
});
