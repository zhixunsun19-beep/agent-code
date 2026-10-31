/**
 * C39d / C44b：pnpm demo:beicheng 在假模型 / 测试库下全过。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { BEICHENG_DEMO_STEPS, runDemoBeicheng } from "../../../scripts/demo-beicheng";
import { createDefaultAsk } from "../src/mall-eval";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const db = createDb(databaseUrl);
afterAll(async () => {
  await db.$client.end();
});

describe("C39d：demo:beicheng", () => {
  it("蔻驰和耐克口语别称分别锁到 COACH / NIKE STYLE，且未核不编链接", () => {
    expect(BEICHENG_DEMO_STEPS).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          question: "蔻驰在哪",
          includes: expect.arrayContaining(["COACH"]),
          excludes: expect.any(RegExp),
        }),
        expect.objectContaining({
          question: "耐克在几楼",
          includes: expect.arrayContaining(["NIKE STYLE"]),
          excludes: expect.any(RegExp),
        }),
      ]),
    );
    for (const question of ["蔻驰在哪", "耐克在几楼"]) {
      const step = BEICHENG_DEMO_STEPS.find((candidate) => candidate.question === question);
      expect(step?.excludes?.test("https://fake.example")).toBe(true);
    }
    const nike = BEICHENG_DEMO_STEPS.find((step) => step.question === "耐克在几楼");
    expect(nike?.excludes?.test("Jordan")).toBe(true);
  });

  it("发现→问店→入口、别称及新核楼层全过", async () => {
    const ask = createDefaultAsk({
      db,
      mallId: "a2000000-0000-4000-8000-000000000001",
      apiBaseUrl: "http://localhost:4000",
    });
    const report = await runDemoBeicheng({ ask, log: () => undefined });
    expect(report.failed).toBe(0);
    expect(report.total).toBe(8);
  });
});
