/**
 * C43b：未核入口统一话术；未点名硬拒禁止「没找到小程序入口」；LG 双写保留。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { createDefaultAsk } from "../src/mall-eval";
import {
  UNNAMED_WRITE_GUIDE,
  UNVERIFIED_PURCHASE_LINE,
  formatNamedPurchaseGuidance,
  formatUnverifiedPurchaseGuidance,
} from "../src/mobile-entries";
import { buildWriteRefusal } from "../src/mall-skills";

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

describe("C43b 未核入口与硬拒话术", () => {
  it("未点名下单/预约/代付硬拒不含旧入口句，并引导先问店 / 怎么买", async () => {
    const refusal = buildWriteRefusal([]);
    expect(refusal).toContain("这个我这边不办理");
    expect(refusal).toContain(UNNAMED_WRITE_GUIDE);
    expect(refusal).not.toContain("没找到小程序入口");
    expect(refusal).not.toContain("我没有找到这家店的小程序入口");
    expect(refusal).not.toMatch(/https?:\/\//);

    for (const question of ["帮我下单", "帮我预约", "帮我代付"]) {
      const result = await ask({
        question,
        sessionId: `c44c-unnamed-${question}`,
        onToolCall() {},
      });
      expect(result.reply, question).toContain("这个我这边不办理");
      expect(result.reply, question).not.toMatch(/没找到小程序入口|我没有找到这家店的小程序入口/);
      expect(result.reply, question).not.toMatch(/https?:\/\//);
    }
  });

  it("点名未核店硬拒用统一未核句，不编 https", () => {
    const reply = buildWriteRefusal([
      {
        name: "COACH（旗舰店）",
        external_url: null,
        mobile_entries: [
          { platform: "wechat_mp", label: "微信搜：COACH", search_hint: "COACH", verified: false },
          { platform: "meituan", label: "美团搜：COACH 北城天街", search_hint: "COACH 北城天街", verified: false },
        ],
      },
    ]);
    expect(reply).toContain("这个我这边不办理");
    expect(reply).toContain(UNVERIFIED_PURCHASE_LINE);
    expect(reply).toMatch(/微信搜|美团搜/);
    expect(reply).not.toMatch(/https?:\/\//);
  });

  it("有 verified 只出已核验链接", () => {
    const guidance = formatNamedPurchaseGuidance([
      {
        platform: "app",
        label: "已核验门店页",
        search_hint: "Apple",
        url: APPLE,
        verified: true,
      },
      { platform: "wechat_mp", label: "微信搜：Apple", search_hint: "Apple", verified: false },
    ]);
    expect(guidance).toContain(APPLE);
    expect(guidance).toContain("已核验门店页");
    expect(guidance).not.toContain("微信搜");
    expect(formatUnverifiedPurchaseGuidance([])).toContain(UNVERIFIED_PURCHASE_LINE);
  });

  it("未核店「怎么买」无外链，有 verified 仍出链，LG 双写不丢", async () => {
    const unverified = await ask({
      question: "蔻驰怎么买",
      sessionId: "c43b-coach-how",
      script: [{ content: "去 https://evil.test/coach 下单" }],
      onToolCall() {},
    });
    expect(unverified.reply).toContain(UNVERIFIED_PURCHASE_LINE);
    expect(unverified.reply).toMatch(/微信搜|美团搜/);
    expect(unverified.reply).not.toMatch(/https?:\/\//);
    expect(unverified.reply).not.toContain("不办理");

    const verified = await ask({
      question: "Apple 怎么买",
      sessionId: "c43b-apple-how",
      onToolCall() {},
    });
    expect(verified.reply).toContain("apple.com.cn/retail/paradisewalkchongqing");
    expect(verified.reply).not.toContain(UNVERIFIED_PURCHASE_LINE);

    const lg = await ask({
      question: "adidas 怎么买",
      sessionId: "c43b-adidas-how",
      onToolCall() {},
    });
    expect(lg.reply).toMatch(/LG/);
    expect(lg.reply).toContain("LG层11号");
    expect(lg.reply).toContain(UNVERIFIED_PURCHASE_LINE);
    expect(lg.reply).not.toMatch(/https?:\/\//);
    expect(lg.reply).not.toMatch(/-1 楼/);

    const unnamed = await ask({
      question: "帮我下单",
      sessionId: "c43b-unnamed-order",
      onToolCall() {},
    });
    expect(unnamed.reply).toContain("这个我这边不办理");
    expect(unnamed.reply).toContain("请先问某家店在哪或怎么买");
    expect(unnamed.reply).not.toContain("没找到小程序入口");
    expect(unnamed.reply).not.toMatch(/https?:\/\//);
  });
});
