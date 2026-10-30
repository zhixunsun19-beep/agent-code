import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");

describe("C39a：3002 冷启动是启用商场名", () => {
  it("顶栏主标题与空态用 mallCard.name，不写死华新", () => {
    const connect = readFileSync(path.join(root, "src/components/MallConnectClient.tsx"), "utf8");
    expect(connect).toContain("/api/mall/active");
    expect(connect).toContain("activeBody.mall.name");
    expect(connect).toContain("data-mall-title");
    expect(connect).toContain("现在逛的是");
    expect(connect).toContain("displayMallName(mallCard.name)");
    expect(connect).toContain("换一家商场要运营在后台改启用档案");
    expect(connect).not.toContain("华新商场");
    expect(connect).not.toContain("华新");
    expect(connect).not.toContain("c2000000-0000-4000-8000-000000000099");
  });
});
