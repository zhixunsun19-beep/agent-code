/**
 * C37a：当前启用商场档案。真名「龙湖·北城天街」；PATCH /mall 改资料；发现挂在这家 mall。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, malls } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { DEFAULT_ACTIVE_MALL_ID, resolveActiveMallId } from "../src/active-mall";
import { buildApp } from "../src/app";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c37a";
const db = createDb(databaseUrl);
const app = buildApp({
  logger: false,
  db,
  chatModel: createFakeChatModel(),
  adminToken: ADMIN_TOKEN,
  apiBaseUrl: "http://localhost:4000",
});
const auth = { authorization: `Bearer ${ADMIN_TOKEN}` };

afterAll(async () => {
  await db
    .update(malls)
    .set({
      name: "龙湖·北城天街",
      address: "重庆市两江新区北城天街 6、8 号",
      description: "龙湖·北城天街导览台（观音桥）：可查店、楼层与步行时间，不替商家下单、不编外链。",
    })
    .where(eq(malls.id, DEFAULT_ACTIVE_MALL_ID));
  await db.$client.end();
  await app.close();
});

describe("C37a：试点商场档案", () => {
  it("ACTIVE_MALL_ID 缺省指向种子商场", () => {
    expect(resolveActiveMallId({})).toBe(DEFAULT_ACTIVE_MALL_ID);
    expect(resolveActiveMallId({ ACTIVE_MALL_ID: "not-a-uuid" })).toBe(DEFAULT_ACTIVE_MALL_ID);
    expect(resolveActiveMallId({ ACTIVE_MALL_ID: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" })).toBe(
      "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    );
  });

  it("公开 GET /api/mall/active 与种子名一致，不含华新", async () => {
    const res = await app.inject({ method: "GET", url: "/api/mall/active" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { mall: { id: string; name: string; agent_id: string | null } };
    expect(body.mall.id).toBe(DEFAULT_ACTIVE_MALL_ID);
    expect(body.mall.name).toBe("龙湖·北城天街");
    expect(body.mall.name).not.toMatch(/华新/);
    expect(body.mall.agent_id).toBe("c2000000-0000-4000-8000-000000000099");
  });

  it("C39a：冷启动公开档案名即种子启用商场，可供 3002 顶栏对齐", async () => {
    const res = await app.inject({ method: "GET", url: "/api/mall/active" });
    const body = res.json() as { mall: { name: string } };
    expect(body.mall.name).toContain("北城天街");
    expect(body.mall.name).toBe("龙湖·北城天街");
  });

  it("GET /.well-known/agent-card.json 挂在启用商场", async () => {
    const res = await app.inject({ method: "GET", url: "/.well-known/agent-card.json" });
    expect(res.statusCode).toBe(200);
    const card = res.json() as { name: string; message_send_url?: string };
    expect(card.name).toContain("龙湖·北城天街");
    expect(card.name).not.toMatch(/华新/);
    expect(card.message_send_url).toContain("c2000000-0000-4000-8000-000000000099");
  });

  it("运营 PATCH /api/admin/mall 改启用商场资料，Agent 名同步", async () => {
    const patched = await app.inject({
      method: "PATCH",
      url: "/api/admin/mall",
      headers: auth,
      payload: { description: "C37a 测改简介，不替商家下单。" },
    });
    expect(patched.statusCode).toBe(200);
    const body = patched.json() as { mall: { description: string; name: string } };
    expect(body.mall.name).toBe("龙湖·北城天街");
    expect(body.mall.description).toContain("C37a 测改简介");

    const publicMall = await app.inject({ method: "GET", url: "/api/mall/active" });
    expect((publicMall.json() as { mall: { description: string } }).mall.description).toContain("C37a 测改简介");
  });
});
