import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const src = readFileSync(
  path.join(__dirname, "../src/components/MerchantCardClient.tsx"),
  "utf8",
);

describe("薄名片会什么列表（测评）", () => {
  it("不把 get_profile / list_links 用 font-mono 原样甩给用户，改友好中文名", () => {
    expect(src).toContain("店铺简介");
    expect(src).toContain("外链列表");
    expect(src).toContain("SKILL_FRIENDLY_NAME");
    expect(src).not.toMatch(/font-mono[^\n]*\{s\.name\}/);
    expect(src).not.toContain("<span className=\"font-mono text-xs\">{s.name}</span>");
  });
});
