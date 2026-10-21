import { describe, expect, it } from "vitest";

import {
  flattenMallMessageSend,
  parseMallAgentIdFromCard,
  visitorScopedContextId,
} from "../src/personal/mall-message-send";

const SEED = "c2000000-0000-4000-8000-000000000099";

describe("C29a：BFF 转发辅助", () => {
  it("从 Card 的 message_send_url 读出种子商场 id", () => {
    expect(
      parseMallAgentIdFromCard({
        message_send_url: `http://localhost:4000/api/agents/${SEED}/message:send`,
      }),
    ).toBe(SEED);
    expect(
      parseMallAgentIdFromCard({
        supportedInterfaces: [{ url: `http://localhost:4000/api/agents/${SEED}` }],
      }),
    ).toBe(SEED);
    expect(parseMallAgentIdFromCard({})).toBeNull();
  });

  it("同一 session_id、不同 IP 得到不同 contextId；同一 IP 追问不变", () => {
    const sid = "session-aaaa";
    const a = visitorScopedContextId("10.0.0.1", sid);
    const b = visitorScopedContextId("10.0.0.2", sid);
    expect(a).not.toBe(b);
    expect(a).toBe(visitorScopedContextId("10.0.0.1", sid));
    expect(a.length).toBeGreaterThanOrEqual(8);
    expect(a.length).toBeLessThanOrEqual(64);
  });

  it("flatten 解析 parts 里的 reply 与 merchants", () => {
    const flat = flattenMallMessageSend({
      message: {
        messageId: "m1",
        contextId: "ctx-1111",
        role: "ROLE_AGENT",
        parts: [
          { text: "可以去示例服装。" },
          { data: { merchants: [{ id: "x", name: "示例服装" }], followups: ["那家在几楼"] } },
        ],
      },
    });
    expect(flat.reply).toBe("可以去示例服装。");
    expect(flat.merchants).toEqual([{ id: "x", name: "示例服装" }]);
    expect(flat.followups).toEqual(["那家在几楼"]);
    expect(flat.contextId).toBe("ctx-1111");
  });

  it("C32d：flatten 带上 shop_qa", () => {
    const flat = flattenMallMessageSend({
      message: {
        parts: [
          { text: "分条" },
          {
            data: {
              shop_qa: [{ question: "能刻字吗", answer: "店家没提到" }],
              truncated_questions: true,
            },
          },
        ],
      },
    });
    expect(flat.shop_qa).toEqual([{ question: "能刻字吗", answer: "店家没提到" }]);
    expect(flat.truncated_questions).toBe(true);
  });
});
