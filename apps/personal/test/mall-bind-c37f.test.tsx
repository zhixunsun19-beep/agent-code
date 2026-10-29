import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");

describe("C37f：3002 绑启用商场档案", () => {
  it("顶栏名从 GET /api/mall/active 读，不写死华新或种子 Agent id", () => {
    const connect = readFileSync(path.join(root, "src/components/MallConnectClient.tsx"), "utf8");
    expect(connect).toContain("/api/mall/active");
    expect(connect).toContain("activeBody.mall.name");
    expect(connect).not.toContain("华新商场");
    expect(connect).not.toContain("c2000000-0000-4000-8000-000000000099");
  });
});
