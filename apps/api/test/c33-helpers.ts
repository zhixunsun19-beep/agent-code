/** C33：店家自助开通测试共用的小工具（假模型、建店、问商场、清理）。 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { agents, createDb, externalCalls, externalClients, genericMerchants, type Db } from "@agent-code/db";
import { config } from "dotenv";
import { eq } from "drizzle-orm";
import { expect } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

export const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
export const CLOTHING_AGENT_ID = "c4000000-0000-4000-8000-000000000001";
export const SEND = `/api/agents/${MALL_AGENT_ID}/message:send`;

export type MallReply = {
  message: {
    parts: Array<{
      text?: string;
      data?: {
        merchants?: Array<{ id: string; name: string; external_url?: string | null }>;
        shop_qa?: Array<{ question: string; answer: string }>;
        compare_blocks?: Array<{ id: string; name: string; answers: Array<{ question: string; answer: string }>; external_url: string | null }>;
        asked_shops?: Array<{ id: string; name: string }>;
        rejected_tools?: Array<{ name: string }>;
      };
    }>;
  };
};

export type C33Env = {
  app: ReturnType<typeof buildApp>;
  db: Db;
  fake: ReturnType<typeof createFakeChatModel>;
  admin: { authorization: string };
  createClient: (allowedSkills?: string[]) => Promise<{ id: string; token: string }>;
  createShop: (overrides?: Record<string, unknown>, publish?: boolean) => Promise<string>;
  setPublished: (agentId: string, on: boolean) => Promise<{ shop: { is_published: boolean; status_label: string } }>;
  ask: (token: string, text: string) => Promise<{ status: number; body: MallReply; text: string }>;
  cleanup: () => Promise<void>;
};

export function makeC33Env(tag: string): C33Env {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("缺少 DATABASE_URL");
  const adminToken = `test-admin-token-${tag}`;
  const db: Db = createDb(databaseUrl);
  const fake = createFakeChatModel();
  const app = buildApp({
    logger: false,
    db,
    chatModel: fake,
    adminToken,
    apiBaseUrl: "http://localhost:4000",
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    messageRateLimiter: createRateLimiter({ limit: 5000 }),
    messageIpRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => beijingWallToUtc("2026-10-08", "14:00"),
  });
  const admin = { authorization: `Bearer ${adminToken}` };
  const clientIds: string[] = [];
  const agentIds: string[] = [];

  async function createClient(allowedSkills?: string[]) {
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: admin,
      payload: { name: `${tag}-${Date.now()}-${Math.random().toString(16).slice(2)}`, allowedSkills },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { id: string; token: string };
    clientIds.push(body.id);
    return body;
  }

  async function createShop(overrides: Record<string, unknown> = {}, publish = true) {
    const { mobile_entries: entriesOverride, miniapp_url: urlOverride, ...rest } = overrides;
    const miniapp_url =
      urlOverride === undefined ? "https://mp.weixin.qq.com/s/test-tea" : urlOverride;
    const mobile_entries =
      entriesOverride ??
      (typeof miniapp_url === "string" && miniapp_url.startsWith("https://")
        ? [
            {
              platform: "wechat_mp",
              label: "店铺外链",
              search_hint: "测试茶饮店",
              url: miniapp_url,
              verified: true,
            },
          ]
        : []);
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/mall/shop-onboard",
      headers: admin,
      payload: {
        name: "测试茶饮店",
        category: "茶饮",
        floor: 3,
        unit_number: "L3-08",
        opening_hours: "10:00-22:00",
        description: "手作果茶（测试用）",
        faq: [{ q: "能外送吗", a: "不外送" }],
        miniapp_url,
        mobile_entries,
        ...rest,
      },
    });
    expect(res.statusCode).toBe(201);
    const id = (res.json() as { agent_id: string }).agent_id;
    agentIds.push(id);
    if (publish) await setPublished(id, true);
    return id;
  }

  async function setPublished(agentId: string, on: boolean) {
    if (on) {
      const submit = await app.inject({
        method: "POST",
        url: `/api/admin/mall/shop-onboard/${agentId}/submit`,
        headers: admin,
      });
      expect(submit.statusCode).toBe(200);
      const res = await app.inject({
        method: "POST",
        url: `/api/admin/mall/generic-merchants/${agentId}/approve`,
        headers: admin,
      });
      expect(res.statusCode).toBe(200);
      return res.json() as { shop: { is_published: boolean; status_label: string } };
    }
    const res = await app.inject({
      method: "POST",
      url: `/api/admin/mall/generic-merchants/${agentId}/unpublish`,
      headers: admin,
    });
    expect(res.statusCode).toBe(200);
    return res.json() as { shop: { is_published: boolean; status_label: string } };
  }

  async function ask(token: string, text: string): Promise<{ status: number; body: MallReply; text: string }> {
    fake.script([]);
    const res = await app.inject({
      method: "POST",
      url: SEND,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        message: {
          role: "ROLE_USER",
          parts: [{ text }],
          contextId: `${tag}-${Math.random().toString(36).slice(2, 14)}`,
        },
      },
    });
    const body = res.json() as MallReply;
    return { status: res.statusCode, body, text: body.message?.parts?.[0]?.text ?? "" };
  }

  async function cleanup() {
    for (const id of clientIds) {
      await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
      await db.delete(externalClients).where(eq(externalClients.id, id));
    }
    for (const id of agentIds) {
      const [row] = await db.select({ gid: agents.genericMerchantId }).from(agents).where(eq(agents.id, id));
      await db.delete(externalCalls).where(eq(externalCalls.agentId, id));
      await db.delete(agents).where(eq(agents.id, id));
      if (row?.gid) await db.delete(genericMerchants).where(eq(genericMerchants.id, row.gid));
    }
    await db.$client.end();
    await app.close();
  }

  return { app, db, fake, admin, createClient, createShop, setPublished, ask, cleanup };
}
