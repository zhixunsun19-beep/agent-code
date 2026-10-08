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

async function main(): Promise<void> {
  const repoRoot = path.resolve(process.cwd());
  config({ path: path.join(repoRoot, ".env") });

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("缺少 DATABASE_URL：请先 cp -n .env.example .env");
    process.exit(1);
  }

  const tokenFile = resolveAssistantTokenFile(repoRoot);
  if (existsSync(tokenFile)) {
    const existing = readFileSync(tokenFile, "utf8").trim();
    if (existing) {
      console.log(`已存在：${tokenFile}（未重复创建凭证）`);
      process.exit(0);
    }
  }

  const db = createDb(databaseUrl);
  try {
    const [named] = await db
      .select()
      .from(externalClients)
      .where(eq(externalClients.name, ASSISTANT_CLIENT_NAME))
      .limit(1);

    if (named) {
      console.log(
        `库里已有「${ASSISTANT_CLIENT_NAME}」（id=${named.id}），但本地文件缺失。` +
          "为安全起见不会重建明文；若确认要换新凭证，请先在后台停用旧凭证并删除该行后再跑。",
      );
      // 演示友好：仍发一张新凭证并写文件（旧哈希作废需用户知情）——按「已存在就提示」语义，不重复建。
      console.log("已存在：库内凭证（未重复创建）");
      process.exit(0);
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
        status: "active",
      })
      .returning();

    if (!created) {
      console.error("创建凭证失败");
      process.exit(1);
    }

    writeAssistantTokenFile(repoRoot, token);
    console.log(`已创建「${ASSISTANT_CLIENT_NAME}」，凭证写入 ${tokenFile}`);
    console.log("（该文件不进 git；勿把内容发到群里）");
  } finally {
    await db.$client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
