import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("C50a：3003 三分区壳与视觉规范", () => {
  it("全页 100dvh，输入钉在底栏，中栏独立滚动，无飞入动效", () => {
    const client = readFileSync(join(root, "src/components/ChatClient.tsx"), "utf8");
    const css = readFileSync(join(root, "src/app/globals.css"), "utf8");
    const layout = readFileSync(join(root, "src/app/layout.tsx"), "utf8");
    const source = `${client}\n${css}\n${layout}`;
    expect(source).toContain("100dvh");
    expect(css).toContain("100dvh");
    expect(css).not.toMatch(/height:\s*100vh\s*;/);
    expect(client).toContain("min-h-0 flex-1 overflow-y-auto");
    expect(client).toMatch(/<footer[\s\S]*<form/);
    expect(client.indexOf("<footer")).toBeGreaterThan(client.indexOf("overflow-y-auto"));
    expect(client).not.toMatch(/animate-|fly|translate-y-full|from-center/);
    expect(source).not.toMatch(/purple|violet|gradient|金箔/);
  });

  it("中文正文字栈、16px 正文与输入、主行动至少 44px，消息列限宽", () => {
    const css = readFileSync(join(root, "src/app/globals.css"), "utf8");
    const client = readFileSync(join(root, "src/components/ChatClient.tsx"), "utf8");
    expect(css).toContain('"Noto Sans SC"');
    expect(css).toContain('"PingFang SC"');
    expect(css).toContain("font-size: 16px");
    expect(css).toContain("line-height: 1.65");
    expect(client).toContain("text-base");
    expect(client).toContain("min-h-11");
    expect(client).toContain("max-w-[680px]");
    expect(client).toContain("safe-area-inset-bottom");
    expect(client).toContain("px-4");
  });
});
