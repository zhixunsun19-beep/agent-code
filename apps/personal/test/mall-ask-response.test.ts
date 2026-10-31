import { describe, expect, it } from "vitest";

import {
  MINIAPP_BUTTON_LABEL,
  OFFICIAL_CHANNEL_HINT,
  UNVERIFIED_PURCHASE_HINT,
  clickableCompareBlockUrl,
  missingVerifiedEntryHint,
  parseMallAskResponse,
  safeExternalUrl,
  shopAskedHint,
} from "../src/lib/mall-ask-response";

describe("C29d：解析 parts 与外链", () => {
  it("从 message.parts 读 reply 和 merchants，只留 http(s) 外链", () => {
    const parsed = parseMallAskResponse({
      message: {
        role: "ROLE_AGENT",
        parts: [
          { text: "可以去示例服装。" },
          {
            data: {
              merchants: [
                {
                  id: "c1",
                  name: "示例服装",
                  type: "generic",
                  floor: 2,
                  tags: ["服装"],
                  reason: "安静",
                  card_url: "/x",
                  external_url: "https://mp.weixin.qq.com/demo-clothing",
                  avatar_state: "idle",
                },
                {
                  id: "c2",
                  name: "无链店",
                  type: "restaurant",
                  floor: 1,
                  tags: [],
                  reason: "",
                  card_url: "/y",
                  external_url: null,
                },
                {
                  id: "c3",
                  name: "坏链",
                  type: "generic",
                  external_url: "javascript:alert(1)",
                },
              ],
              followups: ["那家在几楼"],
              asked_shop: { id: "c1", name: "示例服装" },
            },
          },
        ],
      },
    });
    expect(parsed.reply).toBe("可以去示例服装。");
    expect(parsed.asked_shop).toEqual({ id: "c1", name: "示例服装" });
    expect(parsed.asked_shops).toEqual([{ id: "c1", name: "示例服装" }]);
    expect(shopAskedHint(parsed.asked_shop)).toBe("商场已向「示例服装」询问");
    expect(parsed.merchants[0]?.external_url).toBe("https://mp.weixin.qq.com/demo-clothing");
    expect(parsed.merchants[1]?.external_url).toBeNull();
    expect(parsed.merchants[2]?.external_url).toBeNull();
    expect(missingVerifiedEntryHint(parsed.merchants[1]?.external_url ?? null)).toBe(
      UNVERIFIED_PURCHASE_HINT,
    );
    expect(parsed.followups).toEqual(["那家在几楼"]);
  });

  it("没有 asked_shop / asked_shops 时不编提示", () => {
    expect(shopAskedHint(null)).toBeNull();
    expect(shopAskedHint({ name: "  " })).toBeNull();
    expect(shopAskedHint([])).toBeNull();
  });

  it("两店 asked_shops → 文案含两店名", () => {
    const parsed = parseMallAskResponse({
      reply: "对比了两家。",
      asked_shops: [
        { id: "c1", name: "示例服装" },
        { id: "c2", name: "示例首饰" },
      ],
    });
    expect(parsed.asked_shops).toHaveLength(2);
    expect(shopAskedHint(parsed.asked_shops)).toBe("商场已向「示例服装」「示例首饰」询问");
  });

  it("C32f：对比分块剥掉危险外链，保留各家差别", () => {
    const parsed = parseMallAskResponse({
      difference_summary: "各家差别：谁有小程序方面「示例服装」有说到，「示例首饰」没提到。请自行比较，我不替你决定买哪家。",
      compare_blocks: [
        {
          id: "c1",
          name: "示例服装",
          answers: [{ question: "谁有小程序", answer: "有入口" }],
          external_url: "https://mp.weixin.qq.com/demo-clothing",
          verified: true,
        },
        {
          id: "c2",
          name: "示例首饰",
          answers: [{ question: "谁有小程序", answer: "店家没提到" }],
          external_url: "javascript:alert(1)",
          verified: true,
        },
      ],
    });
    expect(parsed.compare_blocks).toHaveLength(2);
    expect(parsed.compare_blocks[0]?.external_url).toBe("https://mp.weixin.qq.com/demo-clothing");
    expect(parsed.compare_blocks[1]?.external_url).toBeNull();
    expect(parsed.difference_summary).toContain("各家差别");
  });

  it("C32d：解析 shop_qa 分条答案；javascript: 外链丢掉", () => {
    const parsed = parseMallAskResponse({
      reply: "分条",
      shop_qa: [
        { question: "有没有 18k 项链", answer: "店家没提到" },
        { question: "能刻字吗", answer: "店家没提到" },
      ],
      merchants: [
        {
          id: "c2",
          name: "示例首饰",
          type: "generic",
          external_url: "javascript:alert(1)",
        },
      ],
    });
    expect(parsed.shop_qa).toHaveLength(2);
    expect(parsed.shop_qa[0]?.answer).toBe("店家没提到");
    expect(parsed.merchants[0]?.external_url).toBeNull();
    expect(MINIAPP_BUTTON_LABEL).toBe("去商家小程序看看");
    expect(OFFICIAL_CHANNEL_HINT).toBe("请到店家官方渠道");
  });

  it("无外链不强行给假 URL；javascript: / 相对路径丢掉", () => {
    expect(safeExternalUrl(null)).toBeNull();
    expect(safeExternalUrl("")).toBeNull();
    expect(safeExternalUrl("/mall/shop")).toBeNull();
    expect(safeExternalUrl("javascript:alert(1)")).toBeNull();
    expect(safeExternalUrl("https://evil.test/ok")).toBeNull();
    expect(safeExternalUrl("https://example.com/demo/clothing")).toBe("https://example.com/demo/clothing");
    expect(safeExternalUrl("https://mp.weixin.qq.com/demo-clothing")).toBe(
      "https://mp.weixin.qq.com/demo-clothing",
    );
  });

  it("C36e：白名单外的手机入口不带可点链接", () => {
    const parsed = parseMallAskResponse({
      reply: "优衣库在 2 楼。",
      merchants: [
        {
          id: "c1",
          name: "优衣库",
          type: "generic",
          floor: 2,
          tags: ["服装"],
          reason: "",
          card_url: "/x",
          external_url: "https://evil.example/shop",
          mobile_entries: [
            { platform: "wechat_mp", label: "掌上优衣库", search_hint: "掌上优衣库", url: "https://evil.example/u", verified: true },
            { platform: "wechat_mp", label: "官方", search_hint: "官方", url: "https://mp.weixin.qq.com/s/ok", verified: true },
            { platform: "meituan", label: "美团搜：优衣库·重庆", search_hint: "优衣库·重庆" },
          ],
        },
      ],
    });
    const shop = parsed.merchants[0];
    expect(shop?.external_url).toBeNull();
    expect(shop?.mobile_entries[0]?.url).toBeNull();
    expect(shop?.mobile_entries[0]?.label).toBe("掌上优衣库");
    expect(shop?.mobile_entries[1]?.url).toBe("https://mp.weixin.qq.com/s/ok");
    expect(shop?.mobile_entries[2]?.url).toBeNull();
    expect(shop?.mobile_entries[2]?.label).toBe("美团搜：优衣库·重庆");
  });

  it("C37e：未核验的白名单 url 也不做成可点链接；对比块同理", () => {
    const parsed = parseMallAskResponse({
      reply: "对比了两家。",
      merchants: [
        {
          id: "c1",
          name: "未核验店",
          type: "generic",
          mobile_entries: [
            {
              platform: "wechat_mp",
              label: "微信",
              search_hint: "未核验店",
              url: "https://mp.weixin.qq.com/s/unverified",
              verified: false,
            },
          ],
        },
      ],
      compare_blocks: [
        {
          id: "c1",
          name: "未核验店",
          answers: [{ question: "谁有小程序", answer: "有入口" }],
          external_url: "https://mp.weixin.qq.com/s/unverified",
          verified: false,
        },
        {
          id: "c2",
          name: "已核验店",
          answers: [{ question: "谁有小程序", answer: "有入口" }],
          external_url: "https://mp.weixin.qq.com/s/ok",
          verified: true,
        },
      ],
    });
    expect(parsed.merchants[0]?.mobile_entries[0]?.url).toBeNull();
    expect(parsed.compare_blocks[0]?.external_url).toBeNull();
    expect(parsed.compare_blocks[1]?.external_url).toBe("https://mp.weixin.qq.com/s/ok");
    expect(
      clickableCompareBlockUrl({
        external_url: "https://mp.weixin.qq.com/s/ok",
        verified: false,
      }),
    ).toBeNull();
    expect(
      clickableCompareBlockUrl({
        external_url: "https://mp.weixin.qq.com/s/ok",
        verified: true,
      }),
    ).toBe("https://mp.weixin.qq.com/s/ok");
  });
});
