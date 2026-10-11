/**
 * 测试库地址：一律跑在独立的 `<库名>_test` 上，绝不碰开发库。
 * 优先 TEST_DATABASE_URL；否则把 DATABASE_URL（或 .env 里的）库名加上 `_test`。
 */
import { existsSync } from "node:fs";
import path from "node:path";

import { config } from "dotenv";

/** 从当前目录往上找 pnpm-workspace.yaml */
function findRepoRoot(start: string): string {
  let dir = path.resolve(start);
  while (!existsSync(path.join(dir, "pnpm-workspace.yaml"))) {
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(start);
    dir = parent;
  }
  return dir;
}

export const repoRoot = findRepoRoot(process.cwd());

export function resolveTestDatabaseUrl(): { testUrl: string; devUrl: string | null } {
  // 先拿开发库地址（不覆盖已有环境变量）
  const devFromEnv = process.env.AGENTCODE_DEV_DATABASE_URL ?? process.env.DATABASE_URL ?? null;
  if (!devFromEnv) config({ path: path.join(repoRoot, ".env") });
  const devUrl = devFromEnv ?? process.env.DATABASE_URL ?? null;

  const explicit = process.env.TEST_DATABASE_URL?.trim();
  if (explicit) return { testUrl: explicit, devUrl };
  if (!devUrl) {
    throw new Error("缺少 DATABASE_URL / TEST_DATABASE_URL：请在仓库根目录创建 .env");
  }
  const url = new URL(devUrl);
  const name = url.pathname.replace(/^\//, "") || "agentcode";
  url.pathname = `/${name.endsWith("_test") ? name : `${name}_test`}`;
  return { testUrl: url.toString(), devUrl };
}

/** 防呆：测试库名必须以 _test 结尾，且不等于开发库 */
export function assertIsTestDatabase(testUrl: string, devUrl: string | null): void {
  const testName = new URL(testUrl).pathname.replace(/^\//, "");
  if (!testName.endsWith("_test")) {
    throw new Error(`测试库名必须以 _test 结尾，现在是 ${testName}`);
  }
  if (devUrl && new URL(devUrl).pathname === new URL(testUrl).pathname && !devUrl.includes("_test")) {
    throw new Error("测试库和开发库是同一个，拒绝运行");
  }
}
