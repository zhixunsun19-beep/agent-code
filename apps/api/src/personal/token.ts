/**
 * 至洵个人 Agent 的凭证（C22a）。
 * 顺序：PERSONAL_CLIENT_TOKEN → .local/personal-token。文件不进仓库。
 */

import { readLocalClientToken } from "../assistant/token";

export const PERSONAL_TOKEN_RELATIVE_PATH = ".local/personal-token";
export const PERSONAL_TOKEN_MISSING_HINT =
  "尚未配置个人 Agent 凭证，请先在仓库根目录运行 pnpm personal:init";
export const PERSONAL_AGENT_DEFAULT_NAME = "至洵的 Agent";

export function readPersonalToken(options: {
  env?: NodeJS.ProcessEnv;
  repoRoot: string;
}): { token: string | null; source: "env" | "file" | null; hint: string | null } {
  return readLocalClientToken({
    envVar: "PERSONAL_CLIENT_TOKEN",
    relativePath: PERSONAL_TOKEN_RELATIVE_PATH,
    missingHint: PERSONAL_TOKEN_MISSING_HINT,
    env: options.env,
    repoRoot: options.repoRoot,
  });
}
