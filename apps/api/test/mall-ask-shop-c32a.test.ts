/**
 * C32a：点名店名/唯一品类只问那一家；两家店名仍对比；「有没有服装和首饰店」不进对比。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { asksCompareShops } from "../src/mall-memory";
import { asksExistenceOnly, asksNamedShopAsk, resolveNamedGenericShops } from "../src/mall-named-ask";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c32a";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const CLOTHING_AGENT_ID = "c4000000-0000-4000-8000-000000000001";
const JEWELRY_AGENT_ID = "c4000000-0000-4000-8000-000000000002";
const SEND = `/api/agents/${MALL_AGENT_ID}/message:send`;

const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");

const app = buildApp({
  logger: false,
  db,
  chatModel: fake,
  adminToken: ADMIN_TOKEN,
  apiBaseUrl: "http://localhost:4000",
  externalRateLimiter: createRateLimiter({ limit: 5000 }),
  messageRateLimiter: createRateLimiter({ limit: 5000 }),
  messageIpRateLimiter: createRateLimiter({ limit: 5000 }),
  externalNow: () => frozenNow,
});

const createdClientIds: string[] = [];

async function createClient() {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name: `c32a-${Date.now()}-${Math.random().toString(16).slice(2)}`, allowedSkills: ["ask"] },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

function send(token: string, text: string, contextId: string) {
  return app.inject({
    method: "POST",
    url: SEND,
    headers: { authorization: `Bearer ${token}` },
    payload: { message: { role: "ROLE_USER", parts: [{ text }], contextId } },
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

describe("C32a：点名识别", () => {
  it("店名精确/包含、唯一品类直达；多家同名列候选", () => {
    const clothing = { id: "c", name: "示例服装", type: "generic", tags: ["服装"] };
    const jewelry = { id: "j", name: "示例首饰", type: "generic", tags: ["首饰"] };
    const twinA = { id: "t1", name: "同名首饰", type: "generic", tags: ["首饰"] };
    const twinB = { id: "t2", name: "同名首饰", type: "generic", tags: ["首饰"] };
    expect(resolveNamedGenericShops("问问示例首饰有没有项链", [clothing, jewelry]).kind).toBe("one");
    expect(resolveNamedGenericShops("问问示例首饰有没有项链", [clothing, jewelry]).shops[0]?.id).toBe("j");
    expect(resolveNamedGenericShops("问问首饰店有没有 18k", [clothing, jewelry])).toEqual({
      kind: "one",
      shops: [jewelry],
    });
    expect(resolveNamedGenericShops("示例服装和示例首饰谁有小程序", [clothing, jewelry]).kind).toBe(
      "many",
    );
    expect(resolveNamedGenericShops("问问同名首饰", [twinA, twinB]).kind).toBe("ambiguous");
  });

  it("有没有服装和首饰店 不进对比词表；问问 才是点名深问", () => {
    expect(asksExistenceOnly("有没有服装和首饰店")).toBe(true);
    expect(asksCompareShops("有没有服装和首饰店")).toBe(false);
    expect(asksNamedShopAsk("有没有服装和首饰店")).toBe(false);
    expect(asksNamedShopAsk("问问首饰店有没有 18k 金项链")).toBe(true);
  });

  it("问问首饰店… 只调 1 次 ask_shop_agent，目标是首饰店", async () => {
    const client = await createClient();
    fake.script([]);
    const response = await send(
      client.token,
      "帮我问问首饰店有没有 18k 金项链、多少钱一档、能不能刻字",
      "c32a-ctx-named-01",
    );
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      message: {
        parts: Array<{
          text?: string;
          data?: { asked_shop?: { id: string; name: string }; asked_shops?: Array<{ name: string }> };
        }>;
      };
    };
    const data = body.message.parts[1]?.data;
    expect(data?.asked_shop?.name).toBe("演示·示例首饰");
    expect(data?.asked_shops).toHaveLength(1);
    expect(data?.asked_shops?.[0]?.name).toBe("演示·示例首饰");

    const logs = await db.select().from(externalCalls).where(eq(externalCalls.clientId, client.id));
    const shopSends = logs.filter(
      (r) =>
        r.skill === "message:send" &&
        (r.arguments as { via?: string } | undefined)?.via === "ask_shop_agent",
    );
    expect(shopSends).toHaveLength(1);
    expect(shopSends[0]?.agentId).toBe(JEWELRY_AGENT_ID);
    expect(shopSends.some((r) => r.agentId === CLOTHING_AGENT_ID)).toBe(false);
  });

  it("同时提两家店名仍走对比（Phase 17）", async () => {
    const client = await createClient();
    fake.script([]);
    const response = await send(
      client.token,
      "对比一下示例服装和示例首饰谁有小程序",
      "c32a-ctx-compare-01",
    );
    expect(response.statusCode).toBe(200);
    const data = (
      response.json() as {
        message: { parts: Array<{ data?: { asked_shops?: Array<{ name: string }> } }> };
      }
    ).message.parts[1]?.data;
    expect(data?.asked_shops?.map((s) => s.name).sort()).toEqual(["演示·示例服装", "演示·示例首饰"]);
    const logs = await db.select().from(externalCalls).where(eq(externalCalls.clientId, client.id));
    const shopSends = logs.filter(
      (r) =>
        r.skill === "message:send" &&
        (r.arguments as { via?: string } | undefined)?.via === "ask_shop_agent",
    );
    expect(shopSends.length).toBe(2);
  });

  it("有没有服装和首饰店 不进对比路径（不打 ask_shop_agent）", async () => {
    const client = await createClient();
    fake.script([]);
    const response = await send(client.token, "有没有服装和首饰店", "c32a-ctx-exist-01");
    expect(response.statusCode).toBe(200);
    const data = (
      response.json() as {
        message: { parts: Array<{ data?: { asked_shops?: Array<{ name: string }> } }> };
      }
    ).message.parts[1]?.data;
    expect(data?.asked_shops ?? []).toHaveLength(0);
    const logs = await db.select().from(externalCalls).where(eq(externalCalls.clientId, client.id));
    expect(
      logs.filter(
        (r) =>
          r.skill === "message:send" &&
          (r.arguments as { via?: string } | undefined)?.via === "ask_shop_agent",
      ),
    ).toHaveLength(0);
  });
});
