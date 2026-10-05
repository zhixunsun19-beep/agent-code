import { describe, expect, it } from "vitest";

import {
  buildSystemPrompt,
  claimsEditDone,
  claimsOrderPlaced,
  claimsPendingLookup,
  SERVER_FALLBACK_REPLIES,
  UNGROUNDED_FALLBACK_CANCEL,
  type SessionContext,
} from "../src/conversation";
import {
  asksPartySize,
  collectVerifiedItems,
  detectDraftIntent,
  extractPartySize,
  latestPartySize,
  PARTY_SIZE_OUT_OF_RANGE,
  VERIFIED_ITEM_LIMIT,
} from "../src/known-facts";

const CONTEXT: SessionContext = {
  sessionId: "aaaaaaaa-0000-4000-8000-000000000001",
  restaurantId: "bbbbbbbb-0000-4000-8000-000000000001",
  tableId: "cccccccc-0000-4000-8000-000000000001",
  restaurantName: "川味小馆",
  tableLabel: "3",
  openingHours: { "mon-sun": "10:00-22:00" },
  isOpen: true,
};

const ID_A = "f0000000-0000-4000-8000-000000000003";
const ID_B = "f0000000-0000-4000-8000-000000000018";
const ID_C = "f0000000-0000-4000-8000-000000000001";

describe("C12d known-facts 纯函数", () => {
  it("extractPartySize 正例", () => {
    expect(extractPartySize("2位")).toBe(2);
    expect(extractPartySize("两位")).toBe(2);
    expect(extractPartySize("3个人")).toBe(3);
    expect(extractPartySize("一个人")).toBe(1);
    expect(extractPartySize("我们俩")).toBe(2);
    expect(extractPartySize("4人")).toBe(4);
    expect(extractPartySize("十二位")).toBe(12);
    expect(extractPartySize("二十位")).toBe(20);
    expect(extractPartySize("帮我推荐两三道菜，2位")).toBe(2);
  });

  it("extractPartySize 反例与超范围", () => {
    for (const text of [
      "2份",
      "两三道",
      "200元",
      "2号桌",
      "2人份",
      "一人一份",
      "每人一碗米饭",
      "两三个人",
      "几位",
      "叫一位服务员",
    ]) {
      expect(extractPartySize(text)).toBeNull();
    }

    expect(extractPartySize("21位")).toBe(PARTY_SIZE_OUT_OF_RANGE);
    expect(extractPartySize("0位")).toBe(PARTY_SIZE_OUT_OF_RANGE);
  });

  it("latestPartySize 从新到旧，超范围不回退", () => {
    expect(latestPartySize(["改成3位", "帮我推荐两三道菜，2位"])).toBe(3);
    expect(latestPartySize(["就这些，下单", "2位"])).toBe(2);
    expect(latestPartySize(["25位", "2位"])).toBeNull();
    expect(latestPartySize(["你好"])).toBeNull();
    expect(extractPartySize("2位，不对，3位")).toBe(3);
    expect(latestPartySize(["2位，不对，3位"])).toBe(3);
  });

  it("asksPartySize true / false", () => {
    for (const text of [
      "请问您这次是几位用餐？确认后我马上给您生成订单。",
      "请问几位？",
      "一共多少人用餐呢",
      "方便说一下人数吗",
    ]) {
      expect(asksPartySize(text)).toBe(true);
    }

    for (const text of [
      "您想要几个菜？",
      "好的，2 位。请核对后点确认下单",
      "这几道菜适合两三个人吃",
      "您好，有什么可以帮您？",
    ]) {
      expect(asksPartySize(text)).toBe(false);
    }
  });

  it("collectVerifiedItems：六种工具、去重、跳过坏数据、最多 30 道", () => {
    const rows = [
      {
        toolName: "update_draft_order",
        output: {
          items: [{ item_id: ID_A, name: "拍黄瓜新价", unit_price_cents: 2000 }],
          total_cents: 2000,
        },
      },
      {
        toolName: "create_draft_order",
        output: {
          items: [{ item_id: ID_A, name: "拍黄瓜旧", unit_price_cents: 1600 }],
          total_cents: 1600,
        },
      },
      {
        toolName: "get_draft_order",
        output: {
          items: [{ item_id: ID_B, name: "米饭", unit_price_cents: 300 }],
          total_cents: 300,
        },
      },
      {
        toolName: "recommend_items",
        output: {
          items: [{ item_id: ID_C, name: "口水鸡", unit_price_cents: 3800, quantity: 1 }],
          total_cents: 3800,
        },
      },
      {
        toolName: "get_menu_item",
        output: { id: ID_B, name: "米饭详情", priceCents: 300 },
      },
      {
        toolName: "get_menu",
        output: {
          categories: [
            {
              items: [
                { id: ID_A, name: "拍黄瓜菜单", priceCents: 1600 },
                { id: "not-a-uuid", name: "坏", priceCents: 1 },
                { id: ID_C, name: "口水鸡", priceCents: -1 },
                { id: ID_C, name: "口水鸡", priceCents: 38.5 },
                { id: ID_C, name: "", priceCents: 3800 },
              ],
            },
          ],
        },
      },
      { toolName: "get_menu_item", output: null },
      { toolName: "get_menu_item", output: "string" },
      { toolName: "cancel_draft_order", output: { id: ID_A, name: "拍黄瓜", priceCents: 1600 } },
    ];

    const items = collectVerifiedItems(rows);
    expect(items.map((item) => item.itemId)).toEqual([ID_A, ID_B, ID_C]);
    expect(items[0]).toEqual({ itemId: ID_A, name: "拍黄瓜新价", unitPriceCents: 2000 });
    expect(items[1]?.name).toBe("米饭");

    const many = Array.from({ length: 40 }, (_, index) => {
      const hex = index.toString(16).padStart(12, "0");
      return {
        toolName: "get_menu_item" as const,
        output: {
          id: `f0000000-0000-4000-8000-${hex}`,
          name: `菜${index}`,
          priceCents: 100,
        },
      };
    });

    expect(collectVerifiedItems(many)).toHaveLength(VERIFIED_ITEM_LIMIT);
  });

  it("buildSystemPrompt：第 3/17 条与已知信息段", () => {
    const base = buildSystemPrompt(CONTEXT);
    expect(base).toContain("历史对话里出现过的菜名和价格一律不算数");
    expect(base).toContain(
      "顾客自己说过的人数、忌口、预算算数，可以直接用；菜名和价格仍只认工具结果。",
    );
    expect(base).toContain("『本会话已核实的菜』里的 item_id 来自本会话之前的工具结果");
    expect(base).not.toContain("【本桌已知信息】");
    expect(base).not.toContain("【本会话已核实的菜】");

    const withoutNew = base
      .replace("顾客自己说过的人数、忌口、预算算数，可以直接用；菜名和价格仍只认工具结果。", "")
      .replace(
        "\n17. 『本会话已核实的菜』里的 item_id 来自本会话之前的工具结果，可以直接用来调用 create_draft_order、update_draft_order、recommend_items，不必为了拿 id 再调 get_menu。但回答里要出现菜名或金额，仍必须在本回合调用工具，账目照抄本回合工具返回的 bill_text；不要直接念这一段里的价格。",
        "",
      );

    expect(withoutNew).toContain("不要编造菜名");
    expect(withoutNew).toContain("必须在这一轮先调用工具取数");
    expect(withoutNew).toContain("逐字照抄结果里的 bill_text 字段");
    expect(withoutNew).toContain("当前是否营业：营业中");
    expect(withoutNew).toContain("不要再问");

    const withKnown = buildSystemPrompt(CONTEXT, {
      partySize: 2,
      verifiedItems: [{ itemId: ID_A, name: "拍黄瓜", unitPriceCents: 1600 }],
      confirmedOrder: null,
      submittedOrders: [],
    });
    expect(withKnown).toContain("【本桌已知信息】");
    expect(withKnown).toContain("party_size=2");
    expect(withKnown).toContain("【本会话已核实的菜】");
    expect(withKnown).toContain(`item_id=${ID_A}`);
  });

  it("claimsPendingLookup 补词：马上给您 / 这就给您", () => {
    expect(claimsPendingLookup("确认后我马上给您生成订单")).toBe(true);
    expect(claimsPendingLookup("这就给您下单")).toBe(true);
  });

  it("detectDraftIntent：取消整单 / 去掉一道菜", () => {
    for (const text of [
      "取消",
      "不要了，取消",
      "算了不点了",
      "不点了",
      "撤销订单",
      "帮我把订单取消了",
      "都不要了",
      "取消订单吧",
      "这单不要了",
    ]) {
      expect(detectDraftIntent(text)).toBe("cancel_order");
    }

    for (const text of [
      "不要香菜",
      "口水鸡不要了",
      "口水鸡不要香菜",
      "取消口水鸡",
      "算了",
      "不要辣",
      "米饭不要了，其他照旧",
      "少放辣",
    ]) {
      expect(detectDraftIntent(text)).not.toBe("cancel_order");
    }

    for (const text of [
      "口水鸡不要了",
      "去掉米饭",
      "取消口水鸡",
      "米饭不点了",
      "米饭不要了，其他照旧",
    ]) {
      expect(detectDraftIntent(text)).toBe("remove_item");
    }

    expect(detectDraftIntent("不要香菜")).toBeNull();
    expect(detectDraftIntent("少放辣")).toBeNull();
  });

  it("UNGROUNDED_FALLBACK_CANCEL 不进三类声称，且在 SERVER_FALLBACK_REPLIES", () => {
    expect(claimsOrderPlaced(UNGROUNDED_FALLBACK_CANCEL)).toBe(false);
    expect(claimsEditDone(UNGROUNDED_FALLBACK_CANCEL)).toBe(false);
    expect(claimsPendingLookup(UNGROUNDED_FALLBACK_CANCEL)).toBe(false);
    expect(SERVER_FALLBACK_REPLIES.has(UNGROUNDED_FALLBACK_CANCEL)).toBe(true);
  });
});
