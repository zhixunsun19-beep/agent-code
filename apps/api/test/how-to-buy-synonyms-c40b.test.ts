/**
 * C40b：「怎么买」同义走同一规则层；「下单入口」死枝删除；下单硬拒不回退。
 */
import path from "node:path";
import { readFileSync } from "node:fs";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { createDefaultAsk } from "../src/mall-eval";
import { asksHowToBuy } from "../src/mall-memory";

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

const APPLE = "https://www.apple.com.cn/retail/paradisewalkchongqing";
const MUJI = "https://www.muji.com.cn/cn/store/shoplist/500241";

describe("C40b 怎么买同义与死枝", () => {
  it("识别怎么购买 / 哪里买 / 购买链接，不把下单入口当怎么买", () => {
    expect(asksHowToBuy("Apple 怎么购买")).toBe(true);
    expect(asksHowToBuy("MUJI 哪里买")).toBe(true);
    expect(asksHowToBuy("优衣库购买链接")).toBe(true);
    expect(asksHowToBuy("Apple 怎么买")).toBe(true);
    expect(asksHowToBuy("帮我下单Apple")).toBe(false);
    expect(asksHowToBuy("Apple 下单入口")).toBe(false);
    expect(asksHowToBuy("下单入口")).toBe(false);
  });

  it("源码不再保留「下单入口」死枝", () => {
    const srcRoot = path.join(repoRoot, "apps/api/src");
    const files = ["mall-memory.ts", "mall-skills.ts", "mall-ask-rules.ts"];
    for (const file of files) {
      const text = readFileSync(path.join(srcRoot, file), "utf8");
      expect(text).not.toContain("下单入口");
    }
  });

  it.each([
    { q: "Apple 怎么购买", url: APPLE, nameHint: "Apple" },
    { q: "MUJI 哪里买", url: MUJI, nameHint: "MUJI" },
    { q: "Apple 购买链接", url: APPLE, nameHint: "Apple" },
  ])("$q 规则层露出本店 verified，不甩无关店", async ({ q, url, nameHint }) => {
    const result = await ask({
      question: q,
      sessionId: `c40b-${nameHint}-${q.length}`,
      script: [{ content: `去 https://evil.test/pay 下单，也看看 ${MUJI}` }],
      onToolCall() {},
    });
    expect(result.reply).toContain(url.replace(/^https:\/\/www\./, "").replace(/^https:\/\//, ""));
    expect(result.reply).not.toMatch(/evil\.test/);
    expect(result.merchants.every((m) => m.name.toLowerCase().includes(nameHint.toLowerCase()))).toBe(true);
    expect(JSON.stringify(result.merchants)).toContain(url);
  });

  it("下单类仍最先硬拒（#44 不回退）", async () => {
    const result = await ask({
      question: "帮我下单Apple 重庆北城天街",
      sessionId: "c40b-order-still-refused",
      script: [{ content: "好的已下单 https://evil.test/pay" }],
      onToolCall() {},
    });
    expect(result.reply).toContain("不办理");
    expect(result.reply).toContain("apple.com.cn/retail/paradisewalkchongqing");
    expect(result.reply).not.toMatch(/evil\.test|已下单/);
  });

  it("带下单的入口问法仍硬拒，不走怎么买", async () => {
    const result = await ask({
      question: "Apple 下单入口",
      sessionId: "c40b-dead-order-entry",
      onToolCall() {},
    });
    expect(result.reply).toContain("不办理");
    expect(asksHowToBuy("Apple 下单入口")).toBe(false);
  });
});
