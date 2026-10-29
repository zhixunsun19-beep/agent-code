/**
 * C36a：手机入口。只有搜索词、没有 url 可以保存；白名单外的 url 拒绝。
 */
import path from "node:path";

import { agents, createDb, genericMerchants } from "@agent-code/db";
import { config } from "dotenv";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { validateMobileEntries } from "../src/mobile-entries";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c36a";
const db = createDb(databaseUrl);
const app = buildApp({ logger: false, db, adminToken: ADMIN_TOKEN, apiBaseUrl: "http://localhost:4000" });
const auth = { authorization: `Bearer ${ADMIN_TOKEN}` };
const createdAgentIds: string[] = [];

afterAll(async () => {
  for (const id of createdAgentIds) {
    const [row] = await db.select({ gid: agents.genericMerchantId }).from(agents).where(eq(agents.id, id));
    await db.delete(agents).where(eq(agents.id, id));
    if (row?.gid) await db.delete(genericMerchants).where(eq(genericMerchants.id, row.gid));
  }
  await db.$client.end();
  await app.close();
});

function form(overrides: Record<string, unknown> = {}) {
  return {
    name: `C36a入口店-${Math.random().toString(16).slice(2, 8)}`,
    category: "服装",
    floor: 2,
    opening_hours: "10:00-22:00",
    description: "只测手机入口",
    faq: [{ q: "在几楼", a: "二楼" }],
    miniapp_url: null,
    ...overrides,
  };
}

describe("C36a：校验", () => {
  it("只有 search_hint、没有 url 可以通过", () => {
    const parsed = validateMobileEntries([
      { platform: "wechat_mp", label: "微信搜：掌上优衣库", search_hint: "掌上优衣库" },
    ]);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.entries[0]?.url).toBeUndefined();
  });

  it("javascript: 和白名单外域名都拒绝", () => {
    expect(
      validateMobileEntries([
        { platform: "wechat_mp", label: "坏链", search_hint: "坏", url: "javascript:alert(1)" },
      ]).ok,
    ).toBe(false);
    expect(
      validateMobileEntries([
        { platform: "taobao", label: "坏链", search_hint: "坏", url: "https://evil.example/shop" },
      ]).ok,
    ).toBe(false);
  });

  it("白名单 https 可以带上", () => {
    const parsed = validateMobileEntries([
      {
        platform: "meituan",
        label: "美团",
        search_hint: "海底捞·重庆",
        url: "https://i.meituan.com/shop/1",
      },
    ]);
    expect(parsed.ok).toBe(true);
  });
});

describe("C36a：接口", () => {
  it("插入只有搜索词、没有 url 的店 → 成功，库里不编链接", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/mall/shop-onboard",
      headers: auth,
      payload: form({
        mobile_entries: [{ platform: "wechat_mp", label: "微信搜：掌上优衣库", search_hint: "掌上优衣库" }],
      }),
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { agent_id: string; shop: { mobile_entries: Array<{ url?: string; search_hint: string }> } };
    createdAgentIds.push(body.agent_id);
    expect(body.shop.mobile_entries).toEqual([
      { platform: "wechat_mp", label: "微信搜：掌上优衣库", search_hint: "掌上优衣库", verified: false },
    ]);
    const [agent] = await db.select({ gid: agents.genericMerchantId }).from(agents).where(eq(agents.id, body.agent_id));
    const [shop] = await db.select().from(genericMerchants).where(eq(genericMerchants.id, agent!.gid!));
    expect(shop?.mobileEntries?.[0]?.search_hint).toBe("掌上优衣库");
    expect(shop?.mobileEntries?.[0]?.url).toBeUndefined();
  });

  it("白名单外 url → 400，不入库", async () => {
    const name = `C36a坏链-${Math.random().toString(16).slice(2, 8)}`;
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/mall/shop-onboard",
      headers: auth,
      payload: form({
        name,
        mobile_entries: [
          { platform: "taobao", label: "淘宝", search_hint: "某店", url: "https://evil.example/item" },
        ],
      }),
    });
    expect(res.statusCode).toBe(400);
    const body = res.json() as { fields: Record<string, string> };
    expect(body.fields.mobile_entries).toContain("白名单");
    const rows = await db.select().from(genericMerchants).where(eq(genericMerchants.name, name));
    expect(rows).toHaveLength(0);
  });
});
