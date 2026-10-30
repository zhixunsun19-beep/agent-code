/**
 * C39d：pnpm demo:beicheng 在假模型 / 测试库下 exit 0。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { runDemoBeicheng } from "../../../scripts/demo-beicheng";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const db = createDb(databaseUrl);
afterAll(async () => {
  await db.$client.end();
});

describe("C39d：demo:beicheng", () => {
  it("发现→问店→入口三步全过", async () => {
    const { createDefaultAsk } = await import("../src/mall-eval");
    const { runDemoBeicheng } = await import("../../../scripts/demo-beicheng");
    const ask = createDefaultAsk({
      db,
      mallId: "a2000000-0000-4000-8000-000000000001",
      apiBaseUrl: "http://localhost:4000",
    });
    const report = await runDemoBeicheng({ ask, log: () => undefined });
    expect(report.failed).toBe(0);
    expect(report.total).toBe(3);
  });
});
