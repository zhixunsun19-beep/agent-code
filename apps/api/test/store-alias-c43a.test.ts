/**
 * C43a：再扩明确中文/口语别称；只绑种子已有店。
 * 耐克/NIKE 只绑 NIKE STYLE，不与 Jordan 混；不把猛犸象绑到 mont-bell。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { EXTRA_STORE_ALIASES, findNamedMerchants, merchantAliases } from "../src/mall-ask-rules";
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

const NIKE_NAME = "NIKE STYLE";
const COACH_NAME = "COACH（旗舰店）";
const ERDOS_NAME = "ERDOS 鄂尔多斯";
const CHAMPION_NAME = "Champion（重庆北城天街店）";
const MONT_BELL_NAME = "mont-bell";
const JORDAN_NAME = "Jordan";

describe("C43a 别称扩容", () => {
  it("别称表新增 4～8 个明确映射，且不含猛犸象", () => {
    const added = EXTRA_STORE_ALIASES.filter((row) =>
      ["COACH", "NIKE STYLE", "ERDOS", "Champion", "mont-bell"].includes(row.includes),
    );
    const chinese = added.flatMap((row) => row.aliases).filter((alias) => /[\u4e00-\u9fa5]/.test(alias));
    expect(chinese).toEqual(expect.arrayContaining(["蔻驰", "耐克", "鄂尔多斯", "冠军", "蒙特贝尔"]));
    expect(chinese.length).toBeGreaterThanOrEqual(4);
    expect(chinese.length).toBeLessThanOrEqual(8);
    expect(EXTRA_STORE_ALIASES.flatMap((row) => row.aliases)).not.toContain("猛犸象");
  });

  it("蔻驰/耐克/鄂尔多斯/冠军/蒙特贝尔 分别点到种子店", () => {
    expect(merchantAliases(COACH_NAME)).toEqual(expect.arrayContaining(["蔻驰", "COACH"]));
    expect(merchantAliases(NIKE_NAME)).toEqual(expect.arrayContaining(["耐克", "NIKE", "NIKE STYLE"]));
    expect(merchantAliases(ERDOS_NAME)).toEqual(expect.arrayContaining(["鄂尔多斯", "ERDOS"]));
    expect(merchantAliases(CHAMPION_NAME)).toEqual(expect.arrayContaining(["冠军", "Champion"]));
    expect(merchantAliases(MONT_BELL_NAME)).toEqual(expect.arrayContaining(["蒙特贝尔", "mont-bell"]));
  });

  it("耐克/NIKE 只绑 NIKE STYLE，不绑 Jordan / Champion", () => {
    const shops = [
      { id: "nike", name: NIKE_NAME },
      { id: "jordan", name: JORDAN_NAME },
      { id: "champion", name: CHAMPION_NAME },
    ];
    expect(merchantAliases(JORDAN_NAME)).not.toEqual(expect.arrayContaining(["耐克", "NIKE"]));
    expect(merchantAliases(CHAMPION_NAME)).not.toEqual(expect.arrayContaining(["耐克", "NIKE"]));
    expect(findNamedMerchants("耐克怎么买", shops).map((s) => s.id)).toEqual(["nike"]);
    expect(findNamedMerchants("NIKE在几楼", shops).map((s) => s.id)).toEqual(["nike"]);
    expect(findNamedMerchants("Jordan在哪", shops).map((s) => s.id)).toEqual(["jordan"]);
  });

  it("猛犸象不命中 mont-bell", () => {
    const shops = [{ id: "mont", name: MONT_BELL_NAME }];
    expect(merchantAliases(MONT_BELL_NAME)).not.toContain("猛犸象");
    expect(findNamedMerchants("猛犸象在哪", shops)).toEqual([]);
  });

  it("mall-ask 蔻驰 / 耐克 / 鄂尔多斯 / 冠军 能点到对应店", async () => {
    const coach = await ask({ question: "蔻驰在几楼", sessionId: "c43a-coach", onToolCall() {} });
    expect(coach.merchants.some((m) => m.name.includes("COACH"))).toBe(true);
    expect(coach.reply).toMatch(/COACH|蔻驰/);

    const nike = await ask({ question: "耐克在几楼", sessionId: "c43a-nike", onToolCall() {} });
    expect(nike.merchants.length).toBeGreaterThanOrEqual(1);
    expect(nike.merchants.every((m) => m.name === NIKE_NAME)).toBe(true);
    expect(nike.reply).not.toMatch(/Jordan|jordan|Champion|冠军/);

    const nikeEn = await ask({ question: "NIKE在哪", sessionId: "c43a-nike-en", onToolCall() {} });
    expect(nikeEn.merchants.every((m) => m.name === NIKE_NAME)).toBe(true);

    const erdos = await ask({ question: "鄂尔多斯在哪", sessionId: "c43a-erdos", onToolCall() {} });
    expect(erdos.merchants.some((m) => m.name.includes("ERDOS") || m.name.includes("鄂尔多斯"))).toBe(true);

    const champ = await ask({ question: "冠军在哪", sessionId: "c43a-champion", onToolCall() {} });
    expect(champ.merchants.some((m) => m.name.includes("Champion"))).toBe(true);
  });
});
