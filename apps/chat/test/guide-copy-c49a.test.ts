/**
 * C49a：3003 页面源码与可见文案不含内部词。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../src");
const INTERNAL_COPY = /薄名片|测试模型|本商场可发现商家|楼层未核|未核\s*·\s*来源：Phase|Phase\s*\d+|\bpending\b/i;

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(full));
    else if (/\.(tsx?|css)$/.test(name)) out.push(full);
  }
  return out;
}

describe("C49a 3003 页面文案", () => {
  it("src 下可见文案不含内部词", () => {
    const files = listFiles(root);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(text, path.relative(root, file)).not.toMatch(INTERNAL_COPY);
    }
  });
});
