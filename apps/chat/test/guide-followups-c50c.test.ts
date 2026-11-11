import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ASK_THIS_SHOP, parseFollowups } from "../src/lib/shop-card";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("C50c：追问与店卡接线", () => {
  it("只渲染后端给出的短追问，不含购买链接", () => {
    expect(parseFollowups(["问问这家楼层", " https://evil.test/x ", 12, "  "])).toEqual([
      "问问这家楼层",
    ]);
    expect(parseFollowups(undefined)).toEqual([]);
    expect(ASK_THIS_SHOP).toBe("问问这家");
  });

  it("店卡非跳转区可追问，followups 可点并发出，发送中禁用", () => {
    const card = readFileSync(join(root, "src/components/ShopCard.tsx"), "utf8");
    const client = readFileSync(join(root, "src/components/ChatClient.tsx"), "utf8");
    expect(card).toContain("ASK_THIS_SHOP");
    expect(card).toContain("onAsk");
    expect(card).toContain('event.stopPropagation()');
    expect(card).toContain('target="_blank"');
    expect(client).toContain("parseFollowups");
    expect(client).toContain("turn.followups");
    expect(client).toContain("onAsk=");
    expect(client).toContain("askDisabled={sending}");
    expect(client).toContain("disabled={sending}");
    expect(client).not.toContain("薄名片");
  });
});
