import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const chatRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(chatRoot, "../..");

describe("C50f：3002 能力盘点，不实施归档", () => {
  it("sessionStorage / followups / 发送锁已在 3003，3002 仍保留", () => {
    const session = readFileSync(join(chatRoot, "src/lib/guide-session.ts"), "utf8");
    const send = readFileSync(join(chatRoot, "src/lib/guide-send.ts"), "utf8");
    const client = readFileSync(join(chatRoot, "src/components/ChatClient.tsx"), "utf8");
    expect(session).toContain("GUIDE_SESSION_KEY");
    expect(client).toContain("sessionStorage");
    expect(client).toContain("parseFollowups");
    expect(client).toContain("sendLockRef");
    expect(send).toContain("canAcceptSend");

    expect(existsSync(join(repoRoot, "apps/personal/package.json"))).toBe(true);
    const personal = JSON.parse(readFileSync(join(repoRoot, "apps/personal/package.json"), "utf8")) as {
      scripts?: { dev?: string };
    };
    expect(personal.scripts?.dev).toContain("3002");
    const root = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as { scripts?: { dev?: string } };
    expect(root.scripts?.dev).toContain("pnpm -r --parallel dev");

    const inventory = readFileSync(join(repoRoot, "docs/phase36-3002-inventory.md"), "utf8");
    expect(inventory).toContain("C49e 须在本检查通过后再执行");
    expect(inventory).toContain("钱包");
    expect(inventory).toContain("不迁");
  });

  it("3003 未新增钱包或约会入口", () => {
    const client = readFileSync(join(chatRoot, "src/components/ChatClient.tsx"), "utf8");
    expect(client).not.toMatch(/钱包|约会|wallet|appointment/i);
  });
});
