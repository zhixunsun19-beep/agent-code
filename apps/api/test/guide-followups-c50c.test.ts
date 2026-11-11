/**
 * C50c：追问只建议现有导览能力，不许诺步行时间等未对顾客开放的能力。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { createDefaultAsk } from "../src/mall-eval";
import { sanitizeFollowups } from "../src/mall-skills";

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

describe("C50c 追问白名单", () => {
  it("生成层与过滤层都去掉步行时间许诺", () => {
    expect(
      sanitizeFollowups([
        "想看哪家店的外链详情？",
        "要不要帮你算两家店之间的步行时间？",
        "还可以问我：有没有安静的服装店？影城在几楼？",
        "去 https://evil.test 看看",
      ]),
    ).toEqual(["想看哪家店的外链详情？", "还可以问我：有没有安静的服装店？影城在几楼？"]);
  });

  it("想买衣服的 followups 不含步行时间", async () => {
    const result = await ask({
      question: "想买衣服",
      sessionId: "c50c-followups-clothes",
      onToolCall() {},
    });
    expect(result.merchants.length).toBeGreaterThan(0);
    expect(result.followups.length).toBeGreaterThan(0);
    expect(JSON.stringify(result.followups)).not.toMatch(/步行时间|walking_minutes|帮你算两家店/);
  });
});
