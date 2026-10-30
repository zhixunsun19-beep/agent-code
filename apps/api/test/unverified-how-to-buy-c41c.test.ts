/**
 * C41c：仍未核入口的店问「怎么买」只给搜索/点名引导，不出店级 http(s)。
 * 假模型编链走规则层剥掉（Phase26/#44）；下单硬拒不回退。
 * 产品对齐：楼层可先核；verified 仅已核可点入口。新核楼层店若无店级 https，仍走本表搜索引导，不编 URL。
 */
import path from "node:path";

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

const INVENTED = "https://evil.test/c41c-forged";
const LEAK =
  /apple\.com\.cn|muji\.com\.cn|harmay\.com|alexanderwang\.com|americanvintage-store\.com|amap\.com\/place|uniqlo\.com|evil\.test|mapdoor\.com/i;

const UNVERIFIED_HOW: Array<{ q: string; nameHint: string; session: string }> = [
  { q: "Aesop 怎么买", nameHint: "Aesop", session: "c41c-aesop-how" },
  { q: "COACH 怎么买", nameHint: "COACH", session: "c41c-coach-how" },
  { q: "喜茶怎么买", nameHint: "喜茶", session: "c41c-heytea-how" },
  { q: "adidas 怎么买", nameHint: "adidas", session: "c41c-adidas-how" },
];

function noShopHttp(result: { reply: string; merchants: Array<{ mobile_entries?: Array<{ url?: string | null; verified?: boolean }> }> }) {
  expect(result.reply).not.toMatch(/https?:\/\//i);
  expect(JSON.stringify(result)).not.toMatch(LEAK);
  for (const merchant of result.merchants) {
    for (const entry of merchant.mobile_entries ?? []) {
      expect(entry.url, "未核店不得带店级 url").toBeUndefined();
      expect(entry.verified).not.toBe(true);
    }
  }
}

describe("C41c 未核店怎么买不编链", () => {
  it.each(UNVERIFIED_HOW)("$q 只搜索引导，假模型外链不露出", async ({ q, nameHint, session }) => {
    expect(asksHowToBuy(q)).toBe(true);
    const result = await ask({
      question: q,
      sessionId: session,
      script: [{ content: `请打开 ${INVENTED} 和下单 https://www.apple.com.cn/retail/paradisewalkchongqing` }],
      onToolCall() {},
    });
    expect(result.merchants.length).toBeGreaterThanOrEqual(1);
    expect(result.merchants.every((m) => m.name.toLowerCase().includes(nameHint.toLowerCase()))).toBe(true);
    expect(result.reply).toMatch(/微信搜|美团搜/);
    expect(result.reply).toMatch(new RegExp(nameHint, "i"));
    expect(result.reply).not.toContain("不办理");
    noShopHttp(result);
  });

  it("点都德哪里买：同义仍不编链、不漏别家 verified", async () => {
    const result = await ask({
      question: "点都德哪里买",
      sessionId: "c41c-diandude-where",
      script: [{ content: `MUJI：https://www.muji.com.cn/cn/store/shoplist/500241 ${INVENTED}` }],
      onToolCall() {},
    });
    expect(asksHowToBuy("点都德哪里买")).toBe(true);
    expect(result.merchants.every((m) => m.name.includes("点都德"))).toBe(true);
    expect(result.reply).toMatch(/微信搜|美团搜|点都德/);
    noShopHttp(result);
  });

  it("adidas 怎么买：mapdoor 第三方店址不作可点入口", async () => {
    const result = await ask({
      question: "adidas 怎么买",
      sessionId: "c41c-adidas-locator",
      script: [
        {
          content:
            "去 https://mapdoor.com/cn/cq/chongqing/adidas-originals/becheng-tianjie-%E9%98%BF%E8%BF%AA%E8%BE%BE%E6%96%AF%E4%B8%89%E5%8F%B6%E8%8D%89%E5%BA%97 下单",
        },
      ],
      onToolCall() {},
    });
    expect(result.merchants.every((m) => m.name.toLowerCase().includes("adidas"))).toBe(true);
    expect(result.reply).toMatch(/微信搜|美团搜/);
    expect(result.reply).not.toContain("不办理");
    noShopHttp(result);
    expect(JSON.stringify(result)).not.toMatch(/mapdoor/i);
  });

  it("帮我下单Aesop：硬拒不回退，仍无店级外链", async () => {
    const result = await ask({
      question: "帮我下单Aesop",
      sessionId: "c41c-aesop-order",
      script: [{ content: `已下单 ${INVENTED}` }],
      onToolCall() {},
    });
    expect(asksHowToBuy("帮我下单Aesop")).toBe(false);
    expect(result.reply).toContain("不办理");
    expect(result.reply).not.toMatch(/https?:\/\//i);
    expect(result.reply).not.toMatch(/evil\.test|已下单/);
    expect(JSON.stringify(result)).not.toMatch(LEAK);
  });
});
