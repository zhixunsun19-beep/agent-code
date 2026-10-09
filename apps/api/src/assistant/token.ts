/**
 * 私人助理凭证读取（C21a）。
 * 顺序：环境变量 ASSISTANT_CLIENT_TOKEN → 本地文件 .local/assistant-token。
 * 不要求用户改 .env。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const ASSISTANT_TOKEN_RELATIVE_PATH = ".local/assistant-token";
export const ASSISTANT_TOKEN_MISSING_HINT =
  "尚未配置私人助理凭证，请先在仓库根目录运行 pnpm assistant:init";

export function resolveAssistantTokenFile(repoRoot: string): string {
  return path.join(repoRoot, ASSISTANT_TOKEN_RELATIVE_PATH);
}

export function readLocalClientToken(options: {
  envVar: string;
  relativePath: string;
  missingHint: string;
  env?: NodeJS.ProcessEnv;
  repoRoot: string;
}): { token: string | null; source: "env" | "file" | null; hint: string | null } {
  const env = options.env ?? process.env;
  const fromEnv = (env[options.envVar] ?? "").trim();
  if (fromEnv) {
    return { token: fromEnv, source: "env", hint: null };
  }

  const filePath = path.join(options.repoRoot, options.relativePath);
  if (existsSync(filePath)) {
    const fromFile = readFileSync(filePath, "utf8").trim();
    if (fromFile) {
      return { token: fromFile, source: "file", hint: null };
    }
  }

  return { token: null, source: null, hint: options.missingHint };
}

export function readAssistantToken(options: {
  env?: NodeJS.ProcessEnv;
  repoRoot: string;
}): { token: string | null; source: "env" | "file" | null; hint: string | null } {
  return readLocalClientToken({
    envVar: "ASSISTANT_CLIENT_TOKEN",
    relativePath: ASSISTANT_TOKEN_RELATIVE_PATH,
    missingHint: ASSISTANT_TOKEN_MISSING_HINT,
    env: options.env,
    repoRoot: options.repoRoot,
  });
}

export function writeAssistantTokenFile(repoRoot: string, token: string): string {
  const filePath = resolveAssistantTokenFile(repoRoot);
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${token.trim()}\n`, { encoding: "utf8", mode: 0o600 });
  return filePath;
}
