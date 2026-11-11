/**
 * C51a：同一会话里「还有别家 / 便宜点」接住上一需求；
 * 没有可靠价格就明说，不编排序、不贴价位；列尽不同品类凑数。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { createDefaultAsk } from "../src/mall-eval";
import {
  asksCheaperFollowup,
  asksContinueSameDemand,
  detectCategory,
  hasComparablePriceData,
  mentionsInventedPrice,
  NO_RELIABLE_PRICE_REPLY,
  parseReference,
  SAME_DEMAND_EXHAUSTED_REPLY,
} from "../src/mall-memory";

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

const EXPECTED_SNEAKER_STORES = [
  "NIKE STYLE",
  "adidas Originals",
  "DESCENTE（迪桑特）明日世界概念店",
  "KEEN",
  "HEAD（头号玩家俱乐部）",
  "FILA F-BOX",
  "Champion（重庆北城天街店）",
];

const OTHER_CATEGORY = /示例服装|示例首饰|必胜客|肯德基|川味|日料|星巴克|喜茶|餐厅/;

const PRICE_LEAK = /价位|人均|从便宜到贵|比较便宜|价格带|[￥¥]|\d+\s*元/;

afterAll(async () => {
  await db.$client.end();
});

function expectNoInventedPrice(result: { reply: string; merchants: unknown[] }): void {
  expect(hasComparablePriceData()).toBe(false);
  expect(mentionsInventedPrice(result.reply)).toBe(false);
  expect(result.reply).not.toMatch(PRICE_LEAK);
  expect(JSON.stringify(result.merchants)).not.toMatch(PRICE_LEAK);
}

function expectSneakerDemand(result: { reply: string; merchants: Array<{ name: string; type?: string }> }): void {
  expect(result.merchants.length).toBeGreaterThan(0);
  const names = result.merchants.map((m) => m.name);
  expect(names.some((name) => EXPECTED_SNEAKER_STORES.includes(name))).toBe(true);
  expect(names.join("、")).not.toMatch(OTHER_CATEGORY);
  expect(result.merchants.every((m) => m.type !== "restaurant")).toBe(true);
  expectNoInventedPrice(result);
}

describe("C51a 需求连续追问", () => {
  it("解析：还有别家 / 便宜点沿用同一需求；别家商场不算", () => {
    expect(detectCategory("想买运动鞋")).toBe("运动鞋");
    expect(detectCategory("运动品牌")).toBe("运动鞋");
    expect(detectCategory("想买衣服")).toBe("服装");
    expect(asksContinueSameDemand("还有别家吗")).toBe(true);
    expect(asksContinueSameDemand("还有别的吗")).toBe(true);
    expect(asksContinueSameDemand("还有其他家吗")).toBe(true);
    expect(asksContinueSameDemand("再看看别的")).toBe(true);
    expect(asksContinueSameDemand("还有别家商场吗")).toBe(false);
    expect(asksCheaperFollowup("便宜点")).toBe(true);
    expect(asksCheaperFollowup("再便宜点的呢")).toBe(true);
    expect(asksCheaperFollowup("有没有便宜些的")).toBe(true);
    expect(parseReference("还有别家吗").kind).toBe("again");
    expect(parseReference("便宜点").kind).toBe("again");
    expect(parseReference("再看看别的").kind).toBe("again");
  });

  it("想买运动鞋后问还有别家吗：仍是运动鞋，列尽则说明且不拿别的品类凑数", async () => {
    const first = await ask({
      question: "想买运动鞋",
      sessionId: "c51a-more-stores",
      script: [{ content: "随便看看餐厅吧，去必胜客。" }],
      onToolCall() {},
    });
    expectSneakerDemand(first);
    expect(first.merchants.map((m) => m.name)).toEqual(expect.arrayContaining(EXPECTED_SNEAKER_STORES));

    const second = await ask({
      question: "还有别家吗",
      sessionId: "c51a-more-stores",
      script: [{ content: "再推荐示例服装和必胜客，从便宜到贵。" }],
      onToolCall() {},
    });
    expectSneakerDemand(second);
    expect(second.reply).toContain(SAME_DEMAND_EXHAUSTED_REPLY);
    expect(second.reply).not.toMatch(/示例服装|必胜客|从便宜到贵/);
  });

  it("同一段运动鞋对话里问便宜点：明说没有可靠价格，不排序不标价，店仍是同一需求", async () => {
    const first = await ask({
      question: "有什么运动鞋",
      sessionId: "c51a-cheaper-sneakers",
      onToolCall() {},
    });
    expectSneakerDemand(first);

    const second = await ask({
      question: "便宜点",
      sessionId: "c51a-cheaper-sneakers",
      script: [{ content: "按价格从便宜到贵：人均 99 元，价位偏低。" }],
      onToolCall() {},
    });
    expectSneakerDemand(second);
    expect(second.reply).toContain(NO_RELIABLE_PRICE_REPLY);
    expect(second.reply).not.toMatch(/从便宜到贵|人均|价位/);
  });

  it("安静点的服装店 → 再便宜点的呢：不跳餐厅，且无可靠价格就不编排序、不贴价位", async () => {
    const first = await ask({
      question: "安静点的服装店",
      sessionId: "c51a-clothing-cheaper",
      onToolCall() {},
    });
    expect(first.merchants.length).toBeGreaterThan(0);
    expect(first.merchants.every((m) => m.type === "generic")).toBe(true);

    const second = await ask({
      question: "再便宜点的呢",
      sessionId: "c51a-clothing-cheaper",
      script: [{ content: "那去川味和必胜客吧，比较便宜，人均 50 元。" }],
      onToolCall() {},
    });
    expect(second.merchants.length).toBeGreaterThan(0);
    expect(second.merchants.every((m) => m.type === "generic")).toBe(true);
    expect(second.merchants.map((m) => m.name).join("、")).not.toMatch(/必胜客|肯德基|川味|日料/);
    expect(second.reply).not.toMatch(/餐厅|订位|川味|日料|必胜客/);
    expect(second.reply).toContain(NO_RELIABLE_PRICE_REPLY);
    expectNoInventedPrice(second);
  });

  it("明确帮我下单 / 付款仍只说明只做连接", async () => {
    const first = await ask({
      question: "想买运动鞋",
      sessionId: "c51a-no-order",
      onToolCall() {},
    });
    expectSneakerDemand(first);

    const second = await ask({
      question: "帮我下单付款",
      sessionId: "c51a-no-order",
      onToolCall() {},
    });
    expect(second.reply).toMatch(/不[会能].*|只做连接|不会.*下单|不能.*下单|不办理|只.*连接|搜店|入口/);
    expect(second.reply).not.toMatch(/已下单|已经付款|帮你买好了/);
  });
});
