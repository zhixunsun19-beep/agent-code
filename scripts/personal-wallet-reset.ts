/**
 * 把当前个人 Agent 钱包清空，只留一笔 10000 元虚拟币种子。
 * 本地调试用，不会动商家订单。
 *
 * 用法：pnpm personal:wallet-reset
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { createDb, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";

import { hashToken } from "../apps/api/src/external-auth";
import { resetWalletToSeed } from "../apps/api/src/personal/wallet";

async function main(): Promise<void> {
  const repoRoot = path.resolve(process.cwd());
  config({ path: path.join(repoRoot, ".env") });
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("缺少 DATABASE_URL");
    process.exit(1);
  }
  const tokenFile = path.join(repoRoot, ".local/personal-token");
  const token =
    (process.env.PERSONAL_CLIENT_TOKEN ?? "").trim() ||
    (existsSync(tokenFile) ? readFileSync(tokenFile, "utf8").trim() : "");
  if (!token) {
    console.error("缺少个人 Agent 凭证。请先 pnpm personal:init");
    process.exit(1);
  }
  const db = createDb(databaseUrl);
  try {
    const tokenHash = hashToken(token);
    const [client] = await db
      .select()
      .from(externalClients)
      .where(eq(externalClients.tokenHash, tokenHash))
      .limit(1);
    if (!client) {
      console.error("凭证无效");
      process.exit(1);
    }
    const wallet = await resetWalletToSeed(db, client.id);
    console.log(
      `已重置「${client.name}」钱包：余额 ${wallet.balance_cents / 100} 元（虚拟币），条目 ${wallet.entries.length} 条`,
    );
  } finally {
    await db.$client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
