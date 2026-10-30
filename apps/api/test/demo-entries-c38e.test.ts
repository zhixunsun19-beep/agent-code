/**
 * C38e：演示服装/首饰 verified 假链可点且带演示标注；不冒充实店。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, genericMerchants } from "@agent-code/db";
import { inArray } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { entryPlainText } from "../src/mobile-entries";
import { CLOTHING_SEED_EXTERNAL_URL } from "./clothing-seed-entries";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN = "test-admin-c38e";
const db = createDb(databaseUrl);
const app = buildApp({
  logger: false,
  db,
  chatModel: createFakeChatModel(),
  adminToken: ADMIN,
  apiBaseUrl: "http://localhost:4000",
  externalRateLimiter: createRateLimiter({ limit: 2000 }),
  messageRateLimiter: createRateLimiter({ limit: 2000 }),
});
const ops = { authorization: `Bearer ${ADMIN}` };
const MALL_AGENT = "c2000000-0000-4000-8000-000000000099";

afterAll(async () => {
  await db.$client.end();
  await app.close();
});

describe("C38e：演示服装/首饰链", () => {
  it("种子店名带演示，url 仅为 example.com", async () => {
    const rows = await db
      .select({ name: genericMerchants.name, url: genericMerchants.externalUrl, entries: genericMerchants.mobileEntries })
      .from(genericMerchants)
      .where(inArray(genericMerchants.name, ["演示·示例服装", "演示·示例首饰"]));
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.name).toMatch(/演示/);
      expect(row.url).toMatch(/^https:\/\/example\.com\//);
      expect(row.entries.some((entry) => entry.verified === true && entry.url?.includes("example.com"))).toBe(true);
    }
  });

  it("问演示服装想买出现可点演示链；问优衣库不编假 deep link", async () => {
    expect(
      entryPlainText({
        platform: "app",
        label: "演示链接，非真实下单",
        search_hint: "演示·示例服装",
        url: CLOTHING_SEED_EXTERNAL_URL,
        verified: true,
      }),
    ).toContain("演示链接，非真实下单");

    const client = await app.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: ops,
      payload: { name: "c38e-client" },
    });
    const token = (client.json() as { token: string }).token;
    const demoAsk = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT}/message:send`,
      headers: { authorization: `Bearer ${token}` },
      payload: { message: { role: "ROLE_USER", parts: [{ text: "演示服装我想买" }] } },
    });
    const demoDump = JSON.stringify(demoAsk.json());
    expect(demoDump).toContain("example.com/demo/clothing");
    expect(demoDump).toMatch(/演示/);

    const realAsk = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT}/message:send`,
      headers: { authorization: `Bearer ${token}` },
      payload: { message: { role: "ROLE_USER", parts: [{ text: "优衣库小程序链接发我" }] } },
    });
    const realDump = JSON.stringify(realAsk.json());
    expect(realDump).not.toMatch(/uniqlo\.com|weixin\.qq\.com\/s\/uniqlo/i);
    expect(realDump).toContain("amap.com/place/B0FFFQZHFU");
  });
});
