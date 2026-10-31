/**
 * C46c：只给北城种子已有店补 4 个明确中文别称。
 */
import { describe, expect, it } from "vitest";

import { BEICHENG_SHOPS } from "../../../database/seeds/beicheng-merchants";
import { EXTRA_STORE_ALIASES, findNamedMerchants } from "../src/mall-ask-rules";

const SHOPS = BEICHENG_SHOPS.map((shop) => ({ id: String(shop.n), name: shop.name }));

describe("C46c 明确别称小步", () => {
  it.each([
    ["海德在哪", "16"],
    ["斐乐怎么买", "17"],
    ["地素在几楼", "28"],
    ["影石在哪", "30"],
  ])("%s 正命中对应种子店", (question, expectedId) => {
    expect(findNamedMerchants(question, SHOPS).map((shop) => shop.id)).toEqual([expectedId]);
  });

  it("本卡只新增 4 个明确别称，不含猛犸象、Jordan 或模糊大词", () => {
    const added = EXTRA_STORE_ALIASES.filter((row) =>
      ["HEAD（头号玩家俱乐部）", "FILA F-BOX", "DAZZLE", "影石 Insta360"].includes(
        row.includes,
      ),
    );

    expect(added).toHaveLength(4);
    expect(added.flatMap((row) => row.aliases)).toEqual(["海德", "斐乐", "地素", "影石"]);
    expect(EXTRA_STORE_ALIASES.flatMap((row) => row.aliases)).not.toEqual(
      expect.arrayContaining(["猛犸象", "Jordan", "运动", "服装"]),
    );
  });
});
