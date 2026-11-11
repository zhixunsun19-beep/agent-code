/**
 * C44a：「冠军」既是品牌别称也是普通名词；只让明确店铺问法命中 Champion。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import {
  findNamedMerchants,
  isNonStoreChampionQuestion,
  merchantAliases,
} from "../src/mall-ask-rules";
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
const EVENT_QUESTIONS = [
  "世界杯冠军在哪",
  "今天比赛谁是冠军",
  "谁拿了冠军",
  "欧冠冠军是哪队",
  "冠军杯决赛",
] as const;
const VERIFIED_LEAK = /alexanderwang|americanvintage|https?:\/\//i;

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
    for (const question of [...EVENT_QUESTIONS, "谁是冠军", "冠军奖杯在哪", "今年冠军有哪些"]) {
      expect(findNamedMerchants(question, [champion]), question).toEqual([]);
      expect(isNonStoreChampionQuestion(question), question).toBe(true);
    }
  });

  it.each(["冠军在哪", "Champion怎么买", "冠军店在几楼"])(
    "清楚问店「%s」仍返回 Champion",
    async (question) => {
      const result = await ask({
        question,
        sessionId: `c44a-clear-${question}`,
        onToolCall() {},
      });
      expect(result.merchants.some((merchant) => merchant.name.includes("Champion"))).toBe(true);
    },
  );

  it.each(EVENT_QUESTIONS)(
    "赛事语境「%s」不点名 Champion、不返回商户且不泄漏 verified https",
    async (question) => {
      const result = await ask({
        question,
        sessionId: `c44a-event-${question}`,
        script: [
          {
            content:
              "Champion 以及 https://www.alexanderwang.com/sg-zh/stores/chongqingparadisewalk https://www.americanvintage-store.com/us/en/store?id=377",
          },
        ],
        onToolCall() {},
      });
      expect(result.reply).not.toMatch(/Champion/i);
      expect(result.reply).not.toMatch(VERIFIED_LEAK);
      expect(result.merchants).toEqual([]);
      expect(JSON.stringify(result)).not.toMatch(VERIFIED_LEAK);
    },
  );

  it("未点到店的非冠军闲聊也短路，不让模型注入任意商户 verified 链", async () => {
    const result = await ask({
      question: "今年谁获奖了",
      sessionId: "c44a-generic-no-store",
      script: [
        {
          content:
            "去 https://www.alexanderwang.com/sg-zh/stores/chongqingparadisewalk 看看",
        },
      ],
      onToolCall() {},
    });
    expect(result.merchants).toEqual([]);
    expect(JSON.stringify(result)).not.toMatch(VERIFIED_LEAK);
  });

  it("未点名的品类发现可返回店卡；回复不贴链，店卡只带本店已核验入口", async () => {
    const result = await ask({
      question: "推荐服装店",
      sessionId: "c44a-unnamed-category",
      script: [
        {
          content:
            "推荐 https://www.americanvintage-store.com/us/en/store?id=377",
        },
      ],
      onToolCall() {},
    });
    expect(result.merchants.length).toBeGreaterThan(0);
    expect(result.reply).not.toMatch(VERIFIED_LEAK);
    for (const merchant of result.merchants) {
      const entryUrls = (merchant.mobile_entries ?? [])
        .map((entry) => entry.url)
        .filter((url): url is string => Boolean(url));
      if (merchant.external_url) {
        expect(merchant.external_url).toMatch(/^https:\/\//i);
        expect(entryUrls).toContain(merchant.external_url);
      } else {
        expect(entryUrls).toEqual([]);
      }
    }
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
