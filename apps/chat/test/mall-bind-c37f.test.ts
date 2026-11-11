import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");

describe("C37f：3003 绑启用商场档案", () => {
  it("聊天页顶栏从 /api/mall-active 读商场名，不写死华新", () => {
    const client = readFileSync(path.join(root, "src/components/ChatClient.tsx"), "utf8");
    expect(client).toContain("/api/mall-active");
    expect(client).toContain("mallName");
    expect(client).not.toContain("华新商场");
    expect(client).toContain("data-mall-title");
    expect(client).toContain("跟商场聊聊");
    expect(client).toContain("GUIDE_TAGLINE");
    const route = readFileSync(path.join(root, "src/app/api/mall-active/route.ts"), "utf8");
    expect(route).toContain("/api/mall/active");
  });
});
