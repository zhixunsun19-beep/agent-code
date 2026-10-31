/**
 * C44a：「冠军」既是品牌别称也是普通名词；只让明确店铺问法命中 Champion。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { findNamedMerchants, merchantAliases } from "../src/mall-ask-rules";
import { createDefaultAsk } from "../src/mall-eval";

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

const champion = { id: "champion", name: "Champion（重庆北城天街店）" };

describe("C44a 冠军别称收窄", () => {
  it("明确的冠军 / 冠军店 / Champion 问法仍命中种子店", () => {
    expect(merchantAliases(champion.name)).toEqual(
      expect.arrayContaining(["冠军", "冠军店", "Champion"]),
    );
    for (const question of ["冠军在哪", "冠军店在几楼", "Champion 怎么买"]) {
      expect(findNamedMerchants(question, [champion]).map((shop) => shop.id), question).toEqual([
        "champion",
      ]);
    }
  });

  it("比赛、奖项和泛称里的冠军不误命中 Champion", () => {
    for (const question of ["谁是冠军", "世界杯冠军在哪", "冠军奖杯在哪", "今年冠军有哪些"]) {
      expect(findNamedMerchants(question, [champion]), question).toEqual([]);
    }
  });

  it("清楚问店仍返回 Champion；模糊问法不返回 Champion 且不编链接", async () => {
    const clear = await ask({
      question: "冠军在哪",
      sessionId: "c44a-clear",
      onToolCall() {},
    });
    expect(clear.merchants.some((merchant) => merchant.name.includes("Champion"))).toBe(true);

    const vague = await ask({
      question: "世界杯冠军在哪",
      sessionId: "c44a-vague",
      onToolCall() {},
    });
    expect(vague.merchants.some((merchant) => merchant.name.includes("Champion"))).toBe(false);
    expect(vague.reply).not.toMatch(/https?:\/\//);
  });

  it("未点名帮我下单仍硬拒且不编链接", async () => {
    const result = await ask({
      question: "帮我下单",
      sessionId: "c44a-write-refusal",
      onToolCall() {},
    });
    expect(result.reply).toContain("这个我这边不办理");
    expect(result.reply).not.toMatch(/https?:\/\//);
  });
});
