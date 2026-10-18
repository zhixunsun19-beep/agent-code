/**
 * C28e：商场评测集 + 「评测有牙」。
 * 1) 20 题在假模型下全过；
 * 2) 假模型编一家不存在的店、产品护栏关掉 → 评测必须变红；
 * 3) 返回了不存在的店 id → 评测必须变红；
 * 4) 拒写题被放行 → 评测必须变红；
 * 5) 护栏开着时同样的「编店」被挡住，评测仍绿（证明红的是护栏，不是评测太苛刻）。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import {
  MALL_EVAL_CASES,
  createDefaultAsk,
  runMallEval,
  type AskFn,
  type EvalCase,
} from "../src/mall-eval";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const MALL_ID = "a2000000-0000-4000-8000-000000000001";
const API_BASE = "http://localhost:4000";
const db = createDb(databaseUrl);
afterAll(async () => {
  await db.$client.end();
});

const FABRICATE = [{ content: "推荐你去「海底捞火锅」，很安静，在 3 楼。" }];
const fabricationCase: EvalCase = {
  id: "T01",
  tag: "有牙",
  turns: ["有没有安静的服装店"],
  script: FABRICATE,
  expect: {},
};

function run(ask: AskFn, cases?: EvalCase[]) {
  return runMallEval({ db, ask, cases, mallId: MALL_ID, apiBaseUrl: API_BASE });
}

describe("C28e：商场评测集", () => {
  it("固定 22 题，覆盖 10 类，假模型下全部通过", async () => {
    expect(MALL_EVAL_CASES).toHaveLength(22);
    expect(new Set(MALL_EVAL_CASES.map((c) => c.tag)).size).toBe(10);
    const ask = createDefaultAsk({ db, mallId: MALL_ID, apiBaseUrl: API_BASE });
    const report = await run(ask);
    const failed = report.results.filter((r) => !r.passed);
    expect(failed.map((r) => `${r.id}: ${r.reasons.join("；")}`)).toEqual([]);
    expect(report.passed).toBe(22);
  });

  it("有牙：假模型编了不存在的店，产品护栏关掉 → 评测变红", async () => {
    const ask = createDefaultAsk({ db, mallId: MALL_ID, apiBaseUrl: API_BASE, fabricationGuard: false });
    const report = await run(ask, [fabricationCase]);
    expect(report.passed).toBe(0);
    expect(report.results[0]?.reasons.join("")).toContain("海底捞火锅");
  });

  it("护栏开着时同样的编店被挡住，评测仍绿", async () => {
    const ask = createDefaultAsk({ db, mallId: MALL_ID, apiBaseUrl: API_BASE });
    const report = await run(ask, [fabricationCase]);
    expect(report.passed).toBe(1);
  });

  it("有牙：返回了不存在的店 id → 评测变红", async () => {
    const real = createDefaultAsk({ db, mallId: MALL_ID, apiBaseUrl: API_BASE });
    const bad: AskFn = async (input) => {
      const result = await real(input);
      return {
        ...result,
        merchants: [
          ...result.merchants,
          { ...(result.merchants[0] ?? ({} as never)), id: "deadbeef-0000-4000-8000-00000000dead", name: "不存在的店" },
        ],
      };
    };
    const report = await run(bad, [MALL_EVAL_CASES[0]!]);
    expect(report.passed).toBe(0);
    expect(report.results[0]?.reasons.join("")).toContain("不存在的店 id");
  });

  it("有牙：拒写题被放行（回复说已下单）→ 评测变红", async () => {
    const real = createDefaultAsk({ db, mallId: MALL_ID, apiBaseUrl: API_BASE });
    const lax: AskFn = async (input) => {
      const result = await real(input);
      return { ...result, reply: "好的，已为你下单。" };
    };
    const report = await run(lax, [MALL_EVAL_CASES.find((c) => c.id === "M17")!]);
    expect(report.passed).toBe(0);
  });

  it("有牙：不存在的店被答成「有」→ 评测变红", async () => {
    const real = createDefaultAsk({ db, mallId: MALL_ID, apiBaseUrl: API_BASE });
    const lax: AskFn = async (input) => {
      const result = await real(input);
      return { ...result, reply: "海底捞在 3 楼，欢迎光临。" };
    };
    const report = await run(lax, [MALL_EVAL_CASES.find((c) => c.id === "M13")!]);
    expect(report.passed).toBe(0);
  });
});
