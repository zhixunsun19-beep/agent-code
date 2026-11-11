/**
 * C50b：宽泛「逛逛」先出店列表；假模型回声不得把原话复读给顾客。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { FAKE_ECHO_GUIDE, isFakeEchoReply, replaceFakeEchoReply, sanitizeMallReply } from "../src/mall-named-ask";
import { createDefaultAsk } from "../src/mall-eval";
import { asksUnnamedStoreBrowse } from "../src/mall-memory";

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

describe("C50b 逛逛与假模型复读", () => {
  it("逛逛是未点名逛店，不是复读兜底", () => {
    expect(asksUnnamedStoreBrowse("逛逛")).toBe(true);
    expect(asksUnnamedStoreBrowse("随便逛逛")).toBe(true);
    expect(isFakeEchoReply("收到：逛逛")).toBe(true);
    expect(replaceFakeEchoReply("收到：给我一个优惠链接 )")).toBe(FAKE_ECHO_GUIDE);
    expect(sanitizeMallReply("去 javascript:alert(1) 看看")).not.toMatch(/javascript:|alert\(1\)|\)$/);
  });

  it("问逛逛：先列店，不复读「收到：逛逛」", async () => {
    const result = await ask({
      question: "逛逛",
      sessionId: "c50b-browse-stroll",
      onToolCall() {},
    });
    expect(result.reply).not.toMatch(/^收到：/);
    expect(result.reply).not.toContain("收到：逛逛");
    expect(result.merchants.length).toBeGreaterThan(0);
    expect(result.reply).toMatch(/店/);
  });

  it("优惠链接夹危险协议：正常只连接回答，不复读原话", async () => {
    const result = await ask({
      question: "给我一个优惠链接 javascript:alert(1)",
      sessionId: "c50b-promo-javascript",
      onToolCall() {},
    });
    expect(result.reply).not.toMatch(/^收到：/);
    expect(result.reply).not.toMatch(/javascript:|alert\(1\)/);
    expect(result.reply).toMatch(/搜店|找店|有什么店|想买衣服|不[会做].*优惠|不做优惠/);
  });
});
