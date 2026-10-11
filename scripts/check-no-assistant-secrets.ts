/**
 * CI：确保仓库里没有私人助理凭证明文（C21f）。
 * 扫描已跟踪文件；允许 .env.example 里的占位符与文档里的说明。
 *
 * 用法：tsx scripts/check-no-assistant-secrets.ts
 * 自检：ASSISTANT_SECRET_FIXTURE=1 时对假凭证样本应失败退出。
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 像外部客户端 token 的长随机串（避免误伤短测试 token 名） */
const TOKEN_LINE =
  /(?:ASSISTANT_CLIENT_TOKEN|PERSONAL_CLIENT_TOKEN|client_token|clientToken)\s*[=:]\s*["']?(?!replace-with|change-me|ci-test|test-|xxx|your-)[A-Za-z0-9_-]{24,}["']?/i;

/** .local 下的凭证文件被跟踪 */
const LOCAL_TOKEN_PATH = /^\.local\/(?:assistant|personal)-token$/;

const ALLOWED_PATH_PREFIXES = [
  "node_modules/",
  ".git/",
  "pnpm-lock.yaml",
];

function listTrackedFiles(): string[] {
  const out = execFileSync("git", ["ls-files", "-z"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  return out.split("\0").filter(Boolean);
}

export function fileLooksLikeAssistantSecret(relPath: string, content: string): string | null {
  if (LOCAL_TOKEN_PATH.test(relPath.replace(/\\/g, "/"))) {
    return "tracked .local/assistant-token";
  }
  if (relPath.endsWith(".env") && !relPath.endsWith(".env.example")) {
    if (/ASSISTANT_CLIENT_TOKEN\s*=\s*\S+/i.test(content)) {
      return "ASSISTANT_CLIENT_TOKEN in tracked .env";
    }
    if (/PERSONAL_CLIENT_TOKEN\s*=\s*\S+/i.test(content)) {
      return "PERSONAL_CLIENT_TOKEN in tracked .env";
    }
  }
  if (TOKEN_LINE.test(content)) {
    return "assistant token-like assignment";
  }
  return null;
}

export function scanRepoForAssistantSecrets(root = repoRoot): string[] {
  const hits: string[] = [];
  for (const rel of listTrackedFiles()) {
    if (ALLOWED_PATH_PREFIXES.some((p) => rel.startsWith(p))) continue;
    // 扫描脚本自身、以及专门测扫描器的用例：允许拼假样本
    if (rel.includes("check-no-assistant-secrets")) continue;
    if (rel.includes("assistant-c21f.test.ts")) continue;
    const abs = path.join(root, rel);
    let content: string;
    try {
      content = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    const reason = fileLooksLikeAssistantSecret(rel, content);
    if (reason) hits.push(`${rel}: ${reason}`);
  }
  return hits;
}

/** 供测试：对一段假内容跑检查函数 */
export function assertFixtureWouldBeCaught(): void {
  const sample = 'ASSISTANT_CLIENT_TOKEN=sk_live_this_is_a_fake_token_value_xx';
  const reason = fileLooksLikeAssistantSecret("tmp-fixture.env", sample);
  if (!reason) {
    throw new Error("fixture should have been caught");
  }
}

function main(): void {
  if (process.env.ASSISTANT_SECRET_FIXTURE === "1") {
    assertFixtureWouldBeCaught();
    // 再写临时文件走一遍（不进 git）
    const tmp = path.join(repoRoot, "tmp-assistant-secret-fixture.txt");
    fs.writeFileSync(
      tmp,
      "ASSISTANT_CLIENT_TOKEN=sk_live_this_is_a_fake_token_value_xx\n",
      "utf8",
    );
    const reason = fileLooksLikeAssistantSecret(
      "tmp-assistant-secret-fixture.txt",
      fs.readFileSync(tmp, "utf8"),
    );
    fs.unlinkSync(tmp);
    if (!reason) {
      console.error("FIXTURE_MISS");
      process.exit(2);
    }
    console.log("FIXTURE_CAUGHT", reason);
    process.exit(0);
  }

  const hits = scanRepoForAssistantSecrets();
  if (hits.length > 0) {
    console.error("Found possible assistant credential plaintext:");
    for (const h of hits) console.error(`  - ${h}`);
    process.exit(1);
  }
  console.log("ok: no assistant credential plaintext in tracked files");
}

const isDirect =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirect) {
  main();
}
