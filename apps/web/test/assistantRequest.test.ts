import { describe, expect, it, vi } from "vitest";

import {
  assistantErrorMessage,
  buildAssistantChatBody,
  buildAssistantPlanBody,
  mergePlanOptions,
  omitNullFields,
  shouldShowWalkFilmLine,
} from "../src/components/assistantRequest";

describe("assistantRequest omit null", () => {
  it("组请求体的函数遇到 null 字段会去掉", () => {
    const chat = buildAssistantChatBody({
      message: "今晚吃饭看电影",
      history: [],
      contact_name: "测",
      contact_phone: "13800000001",
      conversation_id: null,
      requirements: null,
      trace_id: null,
    });
    expect(chat).toEqual({
      message: "今晚吃饭看电影",
      history: [],
      contact_name: "测",
      contact_phone: "13800000001",
    });
    expect(Object.prototype.hasOwnProperty.call(chat, "conversation_id")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(chat, "trace_id")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(chat, "requirements")).toBe(false);

    const plan = buildAssistantPlanBody({
      option: { id: "o1" },
      requirements: { budget_yuan: 400 },
      options: [{ id: "o1" }],
      selected_index: 0,
      contact_name: "测",
      contact_phone: "13800000001",
      trace_id: null,
    });
    expect(plan.trace_id).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(plan, "trace_id")).toBe(false);
    expect(plan.option).toEqual({ id: "o1" });
  });

  it("omitNullFields 保留非 null 值、丢掉 undefined", () => {
    expect(omitNullFields({ a: 0, b: "", c: null, d: undefined, e: false })).toEqual({
      a: 0,
      b: "",
      e: false,
    });
  });

  it("invalid_request 显示人话并打控制台", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(assistantErrorMessage({ error: "invalid_request", trace_id: "t-1" })).toBe(
      "这句话我没收好，刷新页面再说一次试试",
    );
    expect(spy).toHaveBeenCalled();
    expect(String(spy.mock.calls[0]?.join(" "))).toContain("t-1");
    spy.mockRestore();

    expect(
      assistantErrorMessage({
        error: "assistant_busy",
        message: "刚才去问商家时卡住了，我再帮你试一次就好",
      }),
    ).toBe("刚才去问商家时卡住了，我再帮你试一次就好");
  });

  it("空 options 保留上一轮卡片；非空或 options_replaced 才替换", () => {
    const prev = [{ id: "a" }, { id: "b" }];
    expect(mergePlanOptions(prev, [])).toEqual(prev);
    expect(mergePlanOptions(prev, undefined)).toEqual(prev);
    expect(mergePlanOptions(prev, [{ id: "c" }])).toEqual([{ id: "c" }]);
    expect(mergePlanOptions(prev, [], true)).toEqual([]);
  });

  it("只吃饭/只看电影不显示步行电影行", () => {
    expect(
      shouldShowWalkFilmLine({
        activities: "eat_only",
        restaurant_name: "川味小馆",
        film_title: "",
      }),
    ).toBe(false);
    expect(
      shouldShowWalkFilmLine({
        activities: "both",
        restaurant_name: "川味小馆",
        film_title: "星际穿越",
      }),
    ).toBe(true);
    expect(
      shouldShowWalkFilmLine({
        restaurant_name: "川味小馆",
        film_title: "",
      }),
    ).toBe(false);
  });
});
