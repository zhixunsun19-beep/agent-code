import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const src = readFileSync(path.join(__dirname, "../src/components/WalletClient.tsx"), "utf8");

describe("钱包表格窄屏（测评）", () => {
  it("外包 overflow-x-auto；金额/状态 nowrap；单元格不再重复（虚拟币）", () => {
    expect(src).toContain("overflow-x-auto");
    expect(src).toContain("whitespace-nowrap");
    expect(src).toContain("walletEntryStatus(entry)");
    expect(src).not.toContain("¥{formatYuan(Math.abs(entry.amount_cents))}（虚拟币）");
  });
});
