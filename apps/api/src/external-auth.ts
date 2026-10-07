import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { externalClients, type Db } from "@agent-code/db";
import { eq } from "drizzle-orm";

import { extractBearerToken } from "./auth";

/** 凭证明文前缀长度（后台列表辨认用） */
export const TOKEN_PREFIX_LENGTH = 6;

export type ExternalClientRow = {
  id: string;
  name: string;
  tokenHash: string;
  tokenPrefix: string;
  allowedSkills: string[];
  status: "active" | "disabled";
};

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** 常量时间比较两个 hex / 字符串哈希 */
export function hashesEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) {
    return false;
  }
  return timingSafeEqual(left, right);
}

/** 生成足够长的随机凭证明文（不落库） */
export function generateExternalToken(): string {
  return randomBytes(32).toString("base64url");
}

export type ResolveClientResult =
  | { ok: true; client: ExternalClientRow }
  | { ok: false; reason: "missing_token" | "invalid_token" | "client_disabled" };

/**
 * 从 Authorization 头解析并校验外部凭证。
 * 停用 / 错误 / 缺失一律不当成「找到了」。
 */
export async function resolveExternalClient(
  db: Db,
  authorizationHeader: string | undefined,
): Promise<ResolveClientResult> {
  const token = extractBearerToken(authorizationHeader);
  if (!token) {
    return { ok: false, reason: "missing_token" };
  }

  const tokenHash = hashToken(token);
  const rows = await db.select().from(externalClients);

  // 用常量时间比较哈希，避免按库里顺序短路泄露
  let matched: (typeof rows)[number] | undefined;
  for (const row of rows) {
    if (hashesEqual(row.tokenHash, tokenHash)) {
      matched = row;
      // 不 break：故意扫完，减少时序差异（行数通常很少）
    }
  }

  if (!matched) {
    return { ok: false, reason: "invalid_token" };
  }

  if (matched.status !== "active") {
    return {
      ok: false,
      reason: "client_disabled",
    };
  }

  return {
    ok: true,
    client: {
      id: matched.id,
      name: matched.name,
      tokenHash: matched.tokenHash,
      tokenPrefix: matched.tokenPrefix,
      allowedSkills: matched.allowedSkills ?? [],
      status: matched.status,
    },
  };
}

export async function touchExternalClient(db: Db, clientId: string, at: Date = new Date()): Promise<void> {
  await db.update(externalClients).set({ lastUsedAt: at }).where(eq(externalClients.id, clientId));
}
