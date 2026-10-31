/**
 * C46b：未点名的品类发现保留店名 / 已核楼层，但不带任何商户购买链接。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { createDefaultAsk } from "../src/mall-eval";
import { UNNAMED_DISCOVERY_GUIDE, type MallAskResult } from "../src/mall-skills";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const db = createDb(databaseUrl);
const ask = createDefaultAsk({
  db,
  mallId: "a2000000-0000-4000-8000-000000000001",
  apiBaseUrl: "http://localhost:4000",
});

afterAll(async () => {
  await db.$client.end();
});

function expectSafeDiscovery(result: MallAskResult): void {
  expect(result.merchants.length).toBeGreaterThan(0);
  expect(result.reply).toContain(UNNAMED_DISCOVERY_GUIDE);
  expect(JSON.stringify(result)).not.toMatch(/https?:\/\//i);
  for (const merchant of result.merchants) {
    expect(merchant.name.length).toBeGreaterThan(0);
    expect(merchant.external_url).toBeNull();
    expect(merchant.mobile_entries.every((entry) => !entry.url)).toBe(true);
  }
}

describe("C46b 未点名品类发现", () => {
  it("「有什么运动鞋」列店但剥离 verified URL，并引导点名怎么买", async () => {
    const result = await ask({
      question: "有什么运动鞋",
      sessionId: "c46b-sneakers",
      script: [{ content: "推荐 https://www.alexanderwang.com/sg-zh/stores/chongqingparadisewalk" }],
      onToolCall() {},
    });

    expectSafeDiscovery(result);
    expect(result.merchants.some((merchant) => /NIKE|adidas/i.test(merchant.name))).toBe(true);
  });

  it("「想喝咖啡」保留星巴克店名，全文无 http(s)", async () => {
    const result = await ask({
      question: "想喝咖啡",
      sessionId: "c46b-coffee",
      script: [{ content: "入口 https://www.apple.com.cn/retail/paradisewalkchongqing" }],
      onToolCall() {},
    });

    expectSafeDiscovery(result);
    expect(result.merchants.some((merchant) => merchant.name.includes("星巴克"))).toBe(true);
  });

  it("未点名「帮我下单」仍硬拒且不返回店或链接", async () => {
    const result = await ask({
      question: "帮我下单",
      sessionId: "c46b-write-refusal",
      onToolCall() {},
    });

    expect(result.reply).toContain("这个我这边不办理");
    expect(result.merchants).toEqual([]);
    expect(JSON.stringify(result)).not.toMatch(/https?:\/\//i);
  });
});
