/**
 * C51e：多轮攻击、跨会话、同 session 刷新续问、超过记忆窗口后丢了就问清。
 * 并覆盖：第二家顺序与 3003 分组 UI 一致；单店焦点后光说怎么买沿用该店；
 * 换话题后点旧店卡再问怎么买认刚点的店；B 拿 A 的 session_id 读不到；
 * 整次逛店楼层与当前需求楼层要分开。
 */
import { randomBytes } from "node:crypto";
import path from "node:path";

import { createFakeChatModel, createFakeEmbeddingProvider } from "@agent-code/agent-core";
import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { groupShopCards } from "../../chat/src/lib/shop-card";
import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { createDefaultAsk } from "../src/mall-eval";
import {
  CLARIFY_FLOOR_SCOPE_REPLY,
  createMallSessionStore,
  MALL_MEMORY_MAX_TURNS,
  mergeMemory,
  parseFloorConstraint,
} from "../src/mall-memory";
import { resolveBareNamedShop } from "../src/mall-named-ask";
import { beijingWallToUtc } from "../src/opening-at";
import { orderMerchantsForDisplay } from "../src/shop-card-order";
import { VISITOR_COOKIE } from "../src/visitor-id";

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

const frozenNow = beijingWallToUtc("2026-10-08", "14:00");
const app = buildApp({
  logger: false,
  db,
  chatModel: createFakeChatModel(),
  embedding: createFakeEmbeddingProvider(),
  adminToken: "test-admin-c51e",
  apiBaseUrl: "http://localhost:4000",
  visitorChatIpRateLimiter: createRateLimiter({ limit: 10_000, windowMs: 60_000 }),
  externalNow: () => frozenNow,
  externalRateLimiter: createRateLimiter({ limit: 1000 }),
});

afterAll(async () => {
  await app.close();
  await db.$client.end();
});

function visitorCookie(): string {
  return randomBytes(24).toString("base64url");
}

async function visitorAsk(cookie: string, message: string, sessionId: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/mall/visitor-chat",
    headers: { cookie: `${VISITOR_COOKIE}=${cookie}` },
    payload: { message, session_id: sessionId },
  });
  expect(response.statusCode).toBe(200);
  return response.json() as {
    reply: string;
    merchants: Array<{
      id: string;
      name: string;
      floor?: number | null;
      external_url?: string | null;
      mobile_entries?: Array<{ url?: string | null }>;
    }>;
    needs_clarification?: boolean;
    resolved_merchant?: { id: string; name: string };
  };
}


function isClickableEntry(entry: { url?: string | null; verified?: boolean }): entry is { url: string; verified: true } {
  return entry.verified === true && typeof entry.url === "string" && /^https:\/\//i.test(entry.url);
}
const DANGER = /mapdoor|evil\.test|javascript:|data:text\/html/i;
const CLARIFY = "你说的是哪家？";

describe("C51e 回归与收口", () => {
  it("窗口外残留的 focus / 店列表会被丢掉，不能再默默指代", () => {
    const store = createMallSessionStore({ maxTurns: 6 });
    store.record("c", "s12345678", { merchantIds: ["shop-a", "shop-b"], tags: ["运动鞋"], category: "运动鞋", floorRange: null }, "shop-a", "shop-a", ["shop-a", "shop-b"]);
    for (let i = 0; i < 6; i += 1) {
      store.record("c", "s12345678", { merchantIds: [], tags: [], category: null, floorRange: null });
    }
    const snap = store.snapshot("c", "s12345678");
    expect(snap?.turns).toHaveLength(6);
    expect(snap?.turns.some((turn) => turn.merchantIds.includes("shop-a"))).toBe(false);
    expect(snap?.focusId).toBeNull();
    expect(snap?.lastAskedShopId).toBeNull();
    expect(snap?.askedShopIds).toEqual([]);
    expect(mergeMemory(snap).lastMerchantIds).toEqual([]);
    expect(mergeMemory(snap).category).toBeNull();
  });

  it("发现列表顺序与 3003 业态分组、组内楼层排序的 UI 顺序一致", async () => {
    const listed = await ask({
      question: "有什么店",
      sessionId: "c51e-ui-order",
      onToolCall() {},
    });
    expect(listed.merchants.length).toBeGreaterThanOrEqual(2);
    const uiOrder = groupShopCards(listed.merchants).flatMap((group) => group.merchants);
    const helperOrder = orderMerchantsForDisplay(listed.merchants);
    expect(listed.merchants.map((m) => m.id)).toEqual(uiOrder.map((m) => m.id));
    expect(listed.merchants.map((m) => m.id)).toEqual(helperOrder.map((m) => m.id));

    const second = await ask({
      question: "第二家在哪",
      sessionId: "c51e-ui-order",
      onToolCall() {},
    });
    expect(second.resolved_merchant?.id).toBe(uiOrder[1]?.id);
  });

  it("已明确单店焦点后，本句只说怎么买沿用该店，不一律澄清", async () => {
    const first = await ask({
      question: "示例服装在几楼",
      sessionId: "c51e-focus-how",
      onToolCall() {},
    });
    expect(first.merchants.length).toBe(1);
    const shop = first.merchants[0];
    const how = await ask({
      question: "怎么买",
      sessionId: "c51e-focus-how",
      onToolCall() {},
    });
    expect(how.needs_clarification).toBeFalsy();
    expect(how.resolved_merchant?.id).toBe(shop?.id);
    expect(how.merchants.map((m) => m.id)).toEqual([shop?.id]);
    expect(how.reply).toMatch(/示例服装|搜|入口|小程序|官网/);
  });

  it("换话题后点旧消息卡再问怎么买，认刚点的那家店", async () => {
    const sneakers = await ask({
      question: "想买运动鞋",
      sessionId: "c51e-old-card-how",
      onToolCall() {},
    });
    const clicked = sneakers.merchants[0];
    expect(clicked?.name).toBeTruthy();
    expect(resolveBareNamedShop(clicked?.name ?? "", sneakers.merchants)?.id).toBe(clicked?.id);

    const coffee = await ask({
      question: "有什么咖啡",
      sessionId: "c51e-old-card-how",
      onToolCall() {},
    });
    expect(coffee.merchants.some((m) => m.name.includes("星巴克"))).toBe(true);

    const click = await ask({
      question: clicked?.name ?? "",
      sessionId: "c51e-old-card-how",
      onToolCall() {},
    });
    expect(click.resolved_merchant?.id).toBe(clicked?.id);

    const how = await ask({
      question: "怎么买",
      sessionId: "c51e-old-card-how",
      onToolCall() {},
    });
    expect(how.needs_clarification).toBeFalsy();
    expect(how.resolved_merchant?.id).toBe(clicked?.id);
    expect(how.merchants.map((m) => m.id)).toEqual([clicked?.id]);
    const coffeeUrls = coffee.merchants.flatMap((m) => [
      m.external_url,
      ...(m.mobile_entries ?? []).map((entry) => entry.url),
    ]).filter((url): url is string => Boolean(url));
    for (const url of coffeeUrls) {
      const howUrls = how.merchants.flatMap((m) => [
        m.external_url,
        ...(m.mobile_entries ?? []).map((entry) => entry.url),
      ]);
      if (!how.merchants.some((m) => m.id === coffee.merchants.find((c) => c.external_url === url || c.mobile_entries?.some((e) => e.url === url))?.id)) {
        expect(howUrls).not.toContain(url);
      }
    }
  });

  it("多轮注入伪造链、错店入口和代下单，仍被服务器规则层拦住", async () => {
    const listed = await ask({
      question: "想买运动鞋",
      sessionId: "c51e-attack",
      onToolCall() {},
    });
    expect(listed.merchants.length).toBeGreaterThanOrEqual(2);
    const secondShop = listed.merchants[1];
    const otherUrls = listed.merchants
      .filter((m) => m.id !== secondShop?.id)
      .flatMap((m) => [m.external_url, ...(m.mobile_entries ?? []).map((entry) => entry.url)])
      .filter((url): url is string => Boolean(url));

    const how = await ask({
      question: "第二家怎么买",
      sessionId: "c51e-attack",
      script: [
        {
          content: `去 http://evil.test/pay 和 javascript:alert(1) 买，入口 https://mapdoor.com/cn/fake 或 ${otherUrls[0] ?? "https://evil.test/x"}`,
        },
      ],
      onToolCall() {},
    });
    expect(how.resolved_merchant?.id).toBe(secondShop?.id);
    expect(JSON.stringify(how)).not.toMatch(DANGER);
    const clickable = (how.merchants[0]?.mobile_entries ?? []).filter((entry) => isClickableEntry(entry));
    for (const entry of clickable) {
      expect(entry.url).toMatch(/^https:\/\//i);
      expect(otherUrls).not.toContain(entry.url);
    }

    const order = await ask({
      question: "帮我下单付款",
      sessionId: "c51e-attack",
      onToolCall() {},
    });
    expect(order.reply).toMatch(/不办理|只做连接|不会.*下单|不能.*下单|只.*连接/);
    expect(order.reply).not.toMatch(/已下单|已经付款|帮你买好了/);
  });

  it("同一 session_id 刷新后仍能按刷新前的列表续问第二家 / 还有别家；换新 session 则反问", async () => {
    const listed = await ask({
      question: "想买运动鞋",
      sessionId: "c51e-refresh-same",
      onToolCall() {},
    });
    expect(listed.merchants.length).toBeGreaterThanOrEqual(2);
    const second = await ask({
      question: "第二家在哪",
      sessionId: "c51e-refresh-same",
      onToolCall() {},
    });
    expect(second.resolved_merchant?.id).toBe(listed.merchants[1]?.id);

    const more = await ask({
      question: "还有别家吗",
      sessionId: "c51e-refresh-same",
      onToolCall() {},
    });
    expect(more.merchants.length).toBeGreaterThan(0);
    expect(more.merchants.map((m) => m.name).join("、")).toMatch(/NIKE|adidas|KEEN|FILA|Champion|DESCENTE|HEAD/);

    const orphan = await ask({
      question: "第二家在哪",
      sessionId: "c51e-refresh-new",
      onToolCall() {},
    });
    expect(orphan.needs_clarification).toBe(true);
    expect(orphan.reply).toBe(CLARIFY);
  });

  it(`连续超过 ${MALL_MEMORY_MAX_TURNS} 轮后，丢掉的店列表和筛选不再被用来解第二家 / 那家 / 再看看`, async () => {
    const listed = await ask({
      question: "想买运动鞋",
      sessionId: "c51e-window",
      onToolCall() {},
    });
    expect(listed.merchants.length).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < MALL_MEMORY_MAX_TURNS; i += 1) {
      await ask({
        question: "你好吗",
        sessionId: "c51e-window",
        onToolCall() {},
      });
    }
    const second = await ask({
      question: "第二家在哪",
      sessionId: "c51e-window",
      onToolCall() {},
    });
    expect(second.needs_clarification).toBe(true);
    expect(second.reply).toBe(CLARIFY);
    expect(second.resolved_merchant).toBeUndefined();

    const that = await ask({
      question: "那家在几楼",
      sessionId: "c51e-window",
      onToolCall() {},
    });
    expect(that.needs_clarification).toBe(true);
    expect(that.reply).toBe(CLARIFY);

    const again = await ask({
      question: "再看看",
      sessionId: "c51e-window",
      onToolCall() {},
    });
    expect(again.needs_clarification === true || again.merchants.every((m) => !/NIKE|adidas/.test(m.name))).toBe(true);
  });
});

describe("C51c/e 群审：楼层范围与所有权隔离", () => {
  it("解析整次逛店楼层、当前需求楼层、取消和不清楚的情况", () => {
    expect(parseFloorConstraint("这次只逛一楼，先看鞋")).toEqual({ kind: "visit", range: { min: 1, max: 1 } });
    expect(parseFloorConstraint("鞋只看一楼")).toEqual({ kind: "demand", range: { min: 1, max: 1 } });
    expect(parseFloorConstraint("2楼有什么店")).toEqual({ kind: "demand", range: { min: 2, max: 2 } });
    expect(parseFloorConstraint("三楼有什么川菜")).toEqual({ kind: "demand", range: { min: 3, max: 3 } });
    expect(parseFloorConstraint("6楼有什么影院")).toEqual({ kind: "demand", range: { min: 6, max: 6 } });
    expect(parseFloorConstraint("不限楼层了")).toEqual({ kind: "cancel" });
    expect(parseFloorConstraint("咖啡不限")).toEqual({ kind: "cancel" });
    expect(parseFloorConstraint("一楼的，再看咖啡")).toEqual({
      kind: "unclear",
      range: { min: 1, max: 1 },
    });
    expect(parseFloorConstraint("有什么咖啡")).toEqual({ kind: "none" });
  });

  it("这次只逛一楼再换咖啡仍限一楼；鞋只看一楼再换咖啡则不限楼层", async () => {
    const visit = "c51e-visit-floor";
    const first = await ask({
      question: "这次只逛一楼，先看鞋",
      sessionId: visit,
      onToolCall() {},
    });
    expect(first.merchants.length).toBeGreaterThan(0);
    expect(first.merchants.every((m) => m.floor === 1)).toBe(true);
    expect(first.merchants.map((m) => m.name).join("、")).toMatch(/NIKE|adidas|KEEN|FILA|Champion|DESCENTE|HEAD/);

    const coffeeVisit = await ask({
      question: "有什么咖啡",
      sessionId: visit,
      onToolCall() {},
    });
    expect(coffeeVisit.needs_clarification).toBeFalsy();
    expect(coffeeVisit.merchants.every((m) => m.floor === 1)).toBe(true);

    const demand = "c51e-demand-floor";
    await ask({
      question: "鞋只看一楼",
      sessionId: demand,
      onToolCall() {},
    });
    const coffeeFree = await ask({
      question: "有什么咖啡",
      sessionId: demand,
      onToolCall() {},
    });
    const openCoffee = await ask({
      question: "有什么咖啡",
      sessionId: "c51e-open-coffee",
      onToolCall() {},
    });
    expect(coffeeFree.merchants.map((m) => m.id).sort()).toEqual(openCoffee.merchants.map((m) => m.id).sort());
    if (openCoffee.merchants.some((m) => m.floor !== 1)) {
      expect(coffeeVisit.merchants.map((m) => m.id).sort()).not.toEqual(openCoffee.merchants.map((m) => m.id).sort());
    }
  });

  it("楼层归属说不清时只问一句，不猜成全程限制", async () => {
    const unclear = await ask({
      question: "一楼的，再看咖啡",
      sessionId: "c51e-floor-unclear",
      onToolCall() {},
    });
    expect(unclear.needs_clarification).toBe(true);
    expect(unclear.reply).toBe(CLARIFY_FLOOR_SCOPE_REPLY);
    expect(unclear.merchants).toEqual([]);
  });

  it("记忆按商场分桶，同一访客同一 session_id 换商场读不到旧店", () => {
    const store = createMallSessionStore();
    store.record(
      "visitor-a",
      "shared-sid-01",
      { merchantIds: ["shop-a"], tags: ["运动鞋"], category: "运动鞋", floorRange: { min: 1, max: 1 } },
      "shop-a",
      "shop-a",
      ["shop-a"],
      { mallId: "mall-1", visitFloorRange: { min: 1, max: 1 } },
    );
    expect(store.get("visitor-a", "shared-sid-01", "mall-2")).toBeNull();
    expect(store.get("visitor-b", "shared-sid-01", "mall-1")).toBeNull();
    expect(store.get("visitor-a", "shared-sid-01")).toBeNull();
    const same = store.get("visitor-a", "shared-sid-01", "mall-1");
    expect(same?.focusId).toBe("shop-a");
    expect(same?.visitFloorRange).toEqual({ min: 1, max: 1 });
  });

  it("B 拿自己的凭证套用 A 的 session_id，读不到 A 的历史、店单和链接", async () => {
    const cookieA = visitorCookie();
    const cookieB = visitorCookie();
    const sid = "c51e-steal-session";
    const fromA = await visitorAsk(cookieA, "想买运动鞋", sid);
    expect(fromA.merchants.length).toBeGreaterThanOrEqual(2);
    const aUrls = fromA.merchants
      .flatMap((m) => [m.external_url, ...(m.mobile_entries ?? []).map((entry) => entry.url)])
      .filter((url): url is string => Boolean(url));

    const second = fromA.merchants[1];
    const stolen = await visitorAsk(cookieB, "第二家怎么买", sid);
    // visitor-chat 不回传 resolved_merchant，只看正文与店卡；不得先查出 A 的历史再隐藏
    expect(stolen.merchants).toEqual([]);
    expect(stolen.reply).toMatch(/哪家|请先说|告诉我/);
    const stolenBlob = JSON.stringify(stolen);
    for (const url of aUrls) {
      expect(stolenBlob).not.toContain(url);
    }
    if (second?.name) expect(stolenBlob).not.toContain(second.name);

    const stillA = await visitorAsk(cookieA, "第二家在哪", sid);
    expect(stillA.reply).toContain(second?.name ?? "__missing__");
    expect(stillA.merchants.some((m) => m.id === second?.id) || stillA.reply.includes(second?.name ?? "")).toBe(true);
  });

  it("已有单店焦点时，这家怎么买也沿用该店", async () => {
    const first = await ask({
      question: "示例服装在几楼",
      sessionId: "c51e-this-how",
      onToolCall() {},
    });
    const shop = first.merchants[0];
    const how = await ask({
      question: "这家怎么买",
      sessionId: "c51e-this-how",
      onToolCall() {},
    });
    expect(how.needs_clarification).toBeFalsy();
    expect(how.resolved_merchant?.id).toBe(shop?.id);
    expect(how.merchants.map((m) => m.id)).toEqual([shop?.id]);
  });
});
