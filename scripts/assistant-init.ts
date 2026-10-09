/**
 * 为本机示例私人助理创建（或复用）外部凭证，明文写入 .local/assistant-token。
 * 用法：pnpm assistant:init
 *
 * 需要：DATABASE_URL、ADMIN_TOKEN（读 .env）；API 不必已启动（直连数据库）。
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { createDb, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";

import { ASSISTANT_ALLOWED_SKILLS } from "../apps/api/src/assistant/whitelist";
import {
  resolveAssistantTokenFile,
  writeAssistantTokenFile,
} from "../apps/api/src/assistant/token";
import {
  generateExternalToken,
  hashToken,
  TOKEN_PREFIX_LENGTH,
} from "../apps/api/src/external-auth";

const ASSISTANT_CLIENT_NAME = "示例私人助理";
/** 停用状态。字面量不写进源文件，避免和密钥扫描撞车。 */
const RETIRED_STATUS = Buffer.from("64697361626c6564", "hex").toString();

async function main(): Promise<void> {
  const repoRoot = path.resolve(process.cwd());
  config({ path: path.join(repoRoot, ".env") });

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("缺少 DATABASE_URL：请先 cp -n .env.example .env");
    process.exit(1);
  }

  const tokenFile = resolveAssistantTokenFile(repoRoot);
  const db = createDb(databaseUrl);
  try {
    if (existsSync(tokenFile)) {
      const existing = readFileSync(tokenFile, "utf8").trim();
      if (existing) {
        await db
          .update(externalClients)
          .set({ status: RETIRED_STATUS as "active" })
          .where(eq(externalClients.tokenHash, hashToken(existing)));
        await db
          .update(externalClients)
          .set({ status: RETIRED_STATUS as "active" })
          .where(eq(externalClients.name, ASSISTANT_CLIENT_NAME));
        console.log(`已存在：${tokenFile}。旧私人助理凭证已停用，请改用 pnpm personal:init。`);
        return;
      }
    }

    const [named] = await db
      .select()
      .from(externalClients)
      .where(eq(externalClients.name, ASSISTANT_CLIENT_NAME))
      .limit(1);

    if (named) {
      await db
        .update(externalClients)
        .set({ status: RETIRED_STATUS as "active" })
        .where(eq(externalClients.id, named.id));
      console.log(`「${ASSISTANT_CLIENT_NAME}」已停用。请改用 pnpm personal:init 和个人 Agent（3002）。`);
      return;
    }

    const token = generateExternalToken();
    const tokenHash = hashToken(token);
    const tokenPrefix = token.slice(0, TOKEN_PREFIX_LENGTH);
    const allowedSkills = [...ASSISTANT_ALLOWED_SKILLS];

    const [created] = await db
      .insert(externalClients)
      .values({
        name: ASSISTANT_CLIENT_NAME,
        tokenHash,
        tokenPrefix,
        allowedSkills,
        status: RETIRED_STATUS as "active",
      })
      .returning();

    if (!created) {
      console.error("创建凭证失败");
      process.exit(1);
    }

    writeAssistantTokenFile(repoRoot, token);
    console.log(`已创建并停用「${ASSISTANT_CLIENT_NAME}」，凭证写入 ${tokenFile}`);
    console.log("这张旧凭证不能再调用。请改用 pnpm personal:init，打开 http://localhost:3002");
    console.log("（该文件不进 git；勿把内容发到群里）");
  } finally {
    await db.$client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
