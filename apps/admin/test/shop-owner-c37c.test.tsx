import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");

describe("C37c：3001 店主 / 运营入口分开", () => {
  it("首页有店主入口和商场运营入口", () => {
    const page = readFileSync(path.join(root, "src/app/page.tsx"), "utf8");
    expect(page).toContain("enter-shop");
    expect(page).toContain("enter-ops");
    expect(page).toContain("ShopOwnerBoard");
    expect(page).toContain("MallBoard");
  });

  it("店主表单不显示上架按钮", () => {
    const form = readFileSync(path.join(root, "src/components/ShopOnboardForm.tsx"), "utf8");
    expect(form).toContain('role === "ops" && shop');
    expect(form).toContain("店主资料（只能改自家店）");
    expect(form).toContain("店主不能自己勾选");
    expect(form).toContain("开通-外链已核验");
  });
});
