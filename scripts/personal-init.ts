/**
 * 为至洵的个人 Agent 创建外部凭证，明文写入 .local/personal-token。
 * 用法：pnpm personal:init
 *
 * 需要：DATABASE_URL（读 .env）；API 不必已启动（直连数据库）。
 * 文件不进仓库。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { createDb, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";

import { ASSISTANT_ALLOWED_SKILLS } from "../apps/api/src/assistant/whitelist";
import { PERSONAL_AGENT_DEFAULT_NAME } from "../apps/api/src/personal/token";
import {
  generateExternalToken,
  hashToken,
  TOKEN_PREFIX_LENGTH,
} from "../apps/api/src/external-auth";

const TOKEN_RELATIVE = ".local/personal-token";

function writeTokenFile(repoRoot: string, token: string): string {
  const filePath = path.join(repoRoot, TOKEN_RELATIVE);
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${token.trim()}\n`, { encoding: "utf8", mode: 0o600 });
  return filePath;
}

async function main(): Promise<void> {
  const repoRoot = path.resolve(process.cwd());
  config({ path: path.join(repoRoot, ".env") });

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("缺少 DATABASE_URL：请先 cp -n .env.example .env");
    process.exit(1);
  }

  const tokenFile = path.join(repoRoot, TOKEN_RELATIVE);
  const db = createDb(databaseUrl);
  try {
    if (existsSync(tokenFile)) {
      const existing = readFileSync(tokenFile, "utf8").trim();
      if (existing) {
        const tokenHash = hashToken(existing);
        await db
          .update(externalClients)
          .set({ allowedSkills: [...ASSISTANT_ALLOWED_SKILLS] })
          .where(eq(externalClients.tokenHash, tokenHash));
        console.log(`已存在：${tokenFile}（未重复创建凭证，已把允许的能力更新到当前名单）`);
        return;
      }
    }

    const [named] = await db
      .select()
      .from(externalClients)
      .where(eq(externalClients.name, PERSONAL_AGENT_DEFAULT_NAME))
      .limit(1);

    if (named) {
      console.log(
        `库里已有「${PERSONAL_AGENT_DEFAULT_NAME}」（id=${named.id}），但本地文件缺失。` +
          "为安全起见不会重建明文；若确认要换新凭证，请先在后台停用旧凭证并删除该行后再跑。",
      );
      console.log("已存在：库内凭证（未重复创建）");
      return;
    }

    const token = generateExternalToken();
    const tokenHash = hashToken(token);
    const tokenPrefix = token.slice(0, TOKEN_PREFIX_LENGTH);
    const allowedSkills = [...ASSISTANT_ALLOWED_SKILLS];

    const [created] = await db
      .insert(externalClients)
      .values({
        name: PERSONAL_AGENT_DEFAULT_NAME,
        tokenHash,
        tokenPrefix,
        allowedSkills,
        status: "active",
      })
      .returning();

    if (!created) {
      console.error("创建凭证失败");
      process.exitCode = 1;
      return;
    }

    writeTokenFile(repoRoot, token);
    console.log(`已创建「${PERSONAL_AGENT_DEFAULT_NAME}」，凭证写入 ${tokenFile}`);
    console.log("（该文件不进 git；勿把内容发到群里）");
  } finally {
    await db.$client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
