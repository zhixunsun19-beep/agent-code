/**
 * vitest globalSetup：确保测试库存在、迁移到最新、种子已灌入。
 * 每个用数据库的包跑测试前执行一次；之后 setup 文件把 DATABASE_URL 指过去。
 */
import { execFileSync } from "node:child_process";
import path from "node:path";

import postgres from "postgres";

import { assertIsTestDatabase, repoRoot, resolveTestDatabaseUrl } from "./test-db-url";

async function ensureDatabaseExists(testUrl: string): Promise<void> {
  const target = new URL(testUrl);
  const dbName = target.pathname.replace(/^\//, "");
  // 先直接连测试库；连得上就说明已存在
  const direct = postgres(testUrl, { max: 1, onnotice: () => undefined });
  try {
    await direct`select 1`;
    return;
  } catch (error) {
    if (!String((error as Error).message).includes("does not exist")) throw error;
  } finally {
    await direct.end({ timeout: 1 });
  }
  const admin = new URL(testUrl);
  admin.pathname = "/postgres";
  const sql = postgres(admin.toString(), { max: 1, onnotice: () => undefined });
  try {
    await sql.unsafe(`create database "${dbName.replace(/"/g, "")}"`);
  } catch (error) {
    throw new Error(
      `无法创建测试库 ${dbName}：${(error as Error).message}。` +
        `请用超级用户执行：createdb -O ${target.username} ${dbName}`,
    );
  } finally {
    await sql.end({ timeout: 1 });
  }
}

export default async function setup(): Promise<void> {
  const { testUrl, devUrl } = resolveTestDatabaseUrl();
  assertIsTestDatabase(testUrl, devUrl);
  if (process.env.AGENTCODE_TEST_DB_READY !== testUrl) {
    await ensureDatabaseExists(testUrl);
    const env = { ...process.env, DATABASE_URL: testUrl };
    const tsx = path.join(repoRoot, "node_modules/.bin/tsx");
    const drizzle = path.join(repoRoot, "node_modules/.bin/drizzle-kit");
    execFileSync(drizzle, ["migrate"], { cwd: repoRoot, env, stdio: "pipe" });
    execFileSync(tsx, ["database/seeds/seed.ts"], { cwd: repoRoot, env, stdio: "pipe" });
    process.env.AGENTCODE_TEST_DB_READY = testUrl;
  }
  process.env.DATABASE_URL = testUrl;
}
