/**
 * C49c：官方 Logo 映射只指向仓库内静态文件，不外链。
 */
import { existsSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { isLocalLogoPath, logoUrlForShop, SHOP_LOGO_PATHS } from "../src/shop-logos";

const logosDir = path.resolve(process.cwd(), "../chat/public/logos");

describe("C49c 店铺官方 Logo 映射", () => {
  it("每条映射都是本地路径且对应文件存在", () => {
    const paths = Object.values(SHOP_LOGO_PATHS);
    expect(paths.length).toBeGreaterThan(0);
    for (const logoPath of paths) {
      expect(isLocalLogoPath(logoPath)).toBe(true);
      const file = path.join(logosDir, path.basename(logoPath));
      expect(existsSync(file), `缺少 ${file}`).toBe(true);
    }
  });

  it("未收录的店和非法路径都不给 Logo", () => {
    expect(logoUrlForShop("华新本地女装")).toBeNull();
    expect(logoUrlForShop("adidas Originals")).toBeNull();
    expect(logoUrlForShop("优衣库")).toBeNull();
    expect(isLocalLogoPath("/logos/../apple.png")).toBe(false);
    expect(isLocalLogoPath("https://www.apple.com.cn/homepage/images/wechat/open_graph_logo.png")).toBe(false);
  });
});
