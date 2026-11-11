import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { groupShopCards, type ShopCardMerchant } from "../src/lib/shop-card";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function shop(partial: Partial<ShopCardMerchant> & Pick<ShopCardMerchant, "id" | "name">): ShopCardMerchant {
  return partial;
}

describe("C49d：按业态分组、组内按楼层，不标价", () => {
  it("先按业态分组，组内楼层从低到高，待确认排最后，其他在末组", () => {
    const groups = groupShopCards([
      shop({ id: "1", name: "高楼服装", shop_category: "服装", floor: 5 }),
      shop({ id: "2", name: "待确认茶饮", shop_category: "茶饮", floor: null }),
      shop({ id: "3", name: "地下服装", shop_category: "服装", floor: -1 }),
      shop({ id: "4", name: "一层茶饮", shop_category: "茶饮", floor: 1 }),
      shop({ id: "5", name: "杂项店", shop_category: "其他", floor: 2 }),
      shop({ id: "6", name: "美妆店", shop_category: "美妆", floor: 3 }),
    ]);
    expect(groups.map((group) => group.category)).toEqual(["服装", "美妆", "茶饮", "其他"]);
    expect(groups[0]?.merchants.map((merchant) => merchant.name)).toEqual(["地下服装", "高楼服装"]);
    expect(groups[2]?.merchants.map((merchant) => merchant.name)).toEqual(["一层茶饮", "待确认茶饮"]);
  });

  it("店卡与列表源码不出现价位或价格占位", () => {
    const files = [
      "src/lib/shop-card.ts",
      "src/components/ShopCard.tsx",
      "src/components/ChatClient.tsx",
    ].map((file) => readFileSync(join(root, file), "utf8"));
    const source = files.join("\n");
    expect(source).not.toMatch(/¥|￥|价格待更新|价位|参考价|售价/);
    const client = files[2] ?? "";
    expect(client).toContain("groupShopCards");
    expect(client).not.toContain("薄名片");
  });
});
