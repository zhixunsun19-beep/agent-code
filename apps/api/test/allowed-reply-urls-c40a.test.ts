/**
 * C40a：allowedReplyUrls 只收 verified/clickable；未核 url 不得出现。
 */
import { describe, expect, it } from "vitest";

import {
  collectAllowedReplyUrls,
  stripUnverifiedHttpUrls,
} from "../src/mobile-entries";

const VERIFIED = "https://www.apple.com.cn/retail/paradisewalkchongqing";
const UNVERIFIED = "https://example.com/demo/unverified-c40a";
const FORGED = "https://evil.test/pay";

describe("C40a allowedReplyUrls", () => {
  it("未 verified 的 url 不进入 allowed 列表", () => {
    const allowed = collectAllowedReplyUrls([
      {
        external_url: UNVERIFIED,
        mobile_entries: [
          {
            platform: "app",
            label: "未核验链接",
            search_hint: "未核店",
            url: UNVERIFIED,
            verified: false,
          },
        ],
      },
      {
        external_url: VERIFIED,
        mobile_entries: [
          {
            platform: "app",
            label: "已核验",
            search_hint: "Apple",
            url: VERIFIED,
            verified: true,
          },
        ],
      },
    ]);
    expect(allowed).toEqual([VERIFIED]);
    expect(allowed).not.toContain(UNVERIFIED);
  });

  it("裸 external_url 未伴随 verified 入口时不得进入 allowed", () => {
    const allowed = collectAllowedReplyUrls([
      { external_url: FORGED, mobile_entries: [] },
      {
        external_url: UNVERIFIED,
        mobile_entries: [
          {
            platform: "app",
            label: "有 url 未核",
            search_hint: "假店",
            url: UNVERIFIED,
            verified: false,
          },
        ],
      },
    ]);
    expect(allowed).toEqual([]);
  });

  it("未核 url 即使写进模型草稿也不会被 paint 留下", () => {
    const allowed = collectAllowedReplyUrls([
      {
        external_url: UNVERIFIED,
        mobile_entries: [
          {
            platform: "app",
            label: "未核",
            search_hint: "未核",
            url: UNVERIFIED,
            verified: false,
          },
        ],
      },
    ]);
    const painted = stripUnverifiedHttpUrls(`去 ${UNVERIFIED} 或 ${FORGED} 看看`, allowed);
    expect(painted).not.toContain(UNVERIFIED);
    expect(painted).not.toContain("evil.test");
    expect(painted).not.toMatch(/https?:\/\//);
  });
});
