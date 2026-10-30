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
    expect(form).toContain("无核实 URL 不编链接");
    expect(form).toContain("提交审核");
    expect(form).toContain("rejection-reason");
    expect(form).toContain("驳回原因");
    expect(form).not.toContain('role === "shop" && shop.is_published');
  });

  it("运营面板有待审队列且与店主入口分开", () => {
    const board = readFileSync(path.join(root, "src/components/MallBoard.tsx"), "utf8");
    expect(board).toContain("pending-reviews");
    expect(board).toContain("通过上架");
    expect(board).toContain("店主入口申请");
    expect(board).not.toContain("enter-shop");
  });
});
