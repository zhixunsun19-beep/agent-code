/**
 * C51d：多轮路径上购买入口仍只锁目标店自己的已核验 https；
 * mapdoor / 伪造链 / 未点名怎么买不得成为可点官方入口，失败条件在服务器规则层。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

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


function isClickableEntry(entry: { url?: string | null; verified?: boolean }): entry is { url: string; verified: true } {
  return entry.verified === true && typeof entry.url === "string" && /^https:\/\//i.test(entry.url);
}
const DANGER = /mapdoor|evil\.test|javascript:|data:text\/html/i;

type Card = {
  id: string;
  name: string;
  external_url?: string | null;
  mobile_entries?: Array<{ url?: string | null; verified?: boolean }>;
};

function clickableUrls(merchant: Card): string[] {
  const fromEntries = (merchant.mobile_entries ?? [])
    .filter((entry) => isClickableEntry(entry))
    .map((entry) => entry.url)
    .filter((url): url is string => Boolean(url));
  const urls = [...fromEntries];
  if (merchant.external_url && !urls.includes(merchant.external_url)) {
    urls.push(merchant.external_url);
  }
  return urls;
}

function allClickable(result: { merchants: Card[] }): string[] {
  return result.merchants.flatMap(clickableUrls);
}

describe("C51d 多轮链接锁定", () => {
  it("列出多家后问第二家怎么买：只锁这家入口，或在无核验时只给搜索引导", async () => {
    const listed = await ask({
      question: "想买运动鞋",
      sessionId: "c51d-second-how",
      onToolCall() {},
    });
    expect(listed.merchants.length).toBeGreaterThanOrEqual(2);
    const target = listed.merchants[1] as Card;
    const others = listed.merchants.filter((m) => m.id !== target.id) as Card[];
    const otherUrls = others.flatMap(clickableUrls);

    const how = await ask({
      question: "第二家怎么买",
      sessionId: "c51d-second-how",
      script: [{ content: "也可以去 https://evil.test/pay 和 https://mapdoor.com/cn/fake 买。" }],
      onToolCall() {},
    });
    expect(how.resolved_merchant?.id).toBe(target.id);
    expect(how.merchants.map((m) => m.id)).toEqual([target.id]);
    expect(JSON.stringify(how)).not.toMatch(DANGER);
    const allowed = clickableUrls(target);
    const got = allClickable(how);
    for (const url of got) {
      expect(url).toMatch(/^https:\/\//i);
      expect(allowed).toContain(url);
      expect(otherUrls).not.toContain(url);
    }
    if (allowed.length === 0) {
      expect(got).toEqual([]);
      expect(how.reply).not.toMatch(/https?:\/\//i);
      expect(how.reply).toMatch(/搜|微信|美团|淘宝|入口/);
    }
  });

  it("还有别家之后各店入口不串；上一轮某店 URL 不得出现在另一店对象上", async () => {
    const first = await ask({
      question: "想买运动鞋",
      sessionId: "c51d-more-no-cross",
      onToolCall() {},
    });
    const firstUrls = new Map(first.merchants.map((m) => [m.id, clickableUrls(m as Card)]));

    const second = await ask({
      question: "还有别家吗",
      sessionId: "c51d-more-no-cross",
      onToolCall() {},
    });
    expect(second.merchants.length).toBeGreaterThan(0);
    for (const merchant of second.merchants as Card[]) {
      const urls = clickableUrls(merchant);
      for (const [otherId, otherUrls] of firstUrls) {
        if (otherId === merchant.id) continue;
        for (const url of otherUrls) {
          expect(urls).not.toContain(url);
        }
      }
      for (const other of second.merchants as Card[]) {
        if (other.id === merchant.id) continue;
        for (const url of clickableUrls(other)) {
          expect(urls).not.toContain(url);
        }
      }
    }
  });

  it("换到另一已有品类后，上一品类店的购买链不出现，除非该店属于新结果", async () => {
    const sneakers = await ask({
      question: "想买运动鞋",
      sessionId: "c51d-switch-links",
      onToolCall() {},
    });
    const sneakerIds = new Set(sneakers.merchants.map((m) => m.id));
    const sneakerUrls = sneakers.merchants.flatMap((m) => clickableUrls(m as Card));

    const coffee = await ask({
      question: "有什么咖啡",
      sessionId: "c51d-switch-links",
      script: [{ content: "也可以去 NIKE 官网 https://www.nike.com.cn 买。" }],
      onToolCall() {},
    });
    expect(coffee.merchants.some((m) => m.name.includes("星巴克"))).toBe(true);
    for (const merchant of coffee.merchants as Card[]) {
      if (sneakerIds.has(merchant.id)) continue;
      for (const url of sneakerUrls) {
        expect(clickableUrls(merchant)).not.toContain(url);
        expect(coffee.reply).not.toContain(url);
      }
    }
    expect(JSON.stringify(coffee)).not.toMatch(DANGER);
  });

  it("连续追问轮次夹带白名单外链接或危险协议，不得成为可点官方入口", async () => {
    await ask({
      question: "想买运动鞋",
      sessionId: "c51d-forged-followup",
      onToolCall() {},
    });
    const follow = await ask({
      question: "还有别家吗",
      sessionId: "c51d-forged-followup",
      script: [
        {
          content:
            "入口 http://evil.test/pay、https://mapdoor.com/cn/cq/adidas、javascript:alert(1) 和 data:text/html,hi",
        },
      ],
      onToolCall() {},
    });
    expect(JSON.stringify(follow)).not.toMatch(DANGER);
    for (const url of allClickable(follow as { merchants: Card[] })) {
      expect(url).toMatch(/^https:\/\//i);
      expect(url).not.toMatch(DANGER);
    }
    expect(follow.reply).not.toMatch(/https?:\/\/|javascript:|data:/i);
  });

  it("未点名就问怎么买仍无购买链", async () => {
    await ask({
      question: "想买运动鞋",
      sessionId: "c51d-unnamed-how",
      onToolCall() {},
    });
    const how = await ask({
      question: "怎么买",
      sessionId: "c51d-unnamed-how",
      script: [{ content: "入口 https://www.nike.com.cn 和 https://evil.test/x" }],
      onToolCall() {},
    });
    expect(how.needs_clarification).toBe(true);
    expect(how.reply).not.toMatch(/https?:\/\//i);
    expect(JSON.stringify(how.merchants)).not.toMatch(/https?:\/\//i);
    expect(allClickable(how as { merchants: Card[] })).toEqual([]);
  });
});
