import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_CATEGORY_TONE,
  isLocalLogoPath,
  isTrustedLogoUrl,
  monogramInitial,
  shopCardCategory,
  shopCardTone,
} from "../src/lib/shop-card";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("C49c：大店卡与首字色块", () => {
  it("没有可信 Logo 时用店名首字，不编造链接、不用人形占位", () => {
    expect(monogramInitial("adidas Originals")).toBe("A");
    expect(monogramInitial("COACH（旗舰店）")).toBe("C");
    expect(monogramInitial("星巴克（北城天街跨层概念店）")).toBe("星");
    expect(monogramInitial("   ")).toBe("店");
    expect(isTrustedLogoUrl(null, () => true)).toBe(false);
    expect(isTrustedLogoUrl("https://cdn.example/logo.png", () => true)).toBe(false);
    expect(isTrustedLogoUrl("data:image/png;base64,abc", () => true)).toBe(false);
    expect(isLocalLogoPath("/logos/apple.png")).toBe(true);
    expect(isTrustedLogoUrl("/logos/apple.png")).toBe(true);
    expect(isTrustedLogoUrl("/logos/../secret.png")).toBe(false);
    expect(isTrustedLogoUrl("https://www.apple.com.cn/homepage/images/wechat/open_graph_logo.png")).toBe(false);
  });

  it("Logo 加载失败时退回首字色块，不外链官网图", () => {
    const source = readFileSync(join(root, "src/components/ShopCard.tsx"), "utf8");
    expect(source).toContain("onError");
    expect(source).toContain("monogramInitial");
    expect(source).toContain('display = "none"');
    expect(source).not.toMatch(/https:\/\/www\.apple\.com/);
  });

  it("业态色块是实色字标，不是空白灰块或人形图", () => {
    expect(shopCardCategory({ type: "restaurant" })).toBe("餐饮");
    expect(shopCardCategory({ type: "cinema" })).toBe("影院");
    expect(shopCardCategory({ shop_category: "服装" })).toBe("服装");
    expect(shopCardTone("服装")).toContain("bg-rose-100");
    expect(shopCardTone("未知品类")).toBe(DEFAULT_CATEGORY_TONE);
    expect(DEFAULT_CATEGORY_TONE).toMatch(/bg-teal-800/);
    const source = readFileSync(join(root, "src/components/ShopCard.tsx"), "utf8");
    expect(source).not.toMatch(/avatar|user-circle|silhouette|placeholder\.com/i);
    expect(source).toContain("h-16 w-16");
    expect(source).toContain("monogramInitial");
    expect(source).toContain("isTrustedLogoUrl");
    expect(source).not.toContain("薄名片");
    const client = readFileSync(join(root, "src/components/ChatClient.tsx"), "utf8");
    expect(client).toContain("<ShopCard");
    expect(client).not.toContain("grid-cols-2");
  });
});
