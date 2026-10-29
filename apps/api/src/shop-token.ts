/**
 * C37c：店主轻身份。口令形如 shp_…，库里只存 sha256。
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { agents, genericMerchants, type Db } from "@agent-code/db";
import { and, eq } from "drizzle-orm";

export const SHOP_TOKEN_PREFIX = "shp_";

export type MallAuth =
  | { role: "ops" }
  | { role: "shop"; genericId: string; agentId: string };

export type ShopTokenRow = { genericId: string; agentId: string };

export function generateShopToken(): string {
  return `${SHOP_TOKEN_PREFIX}${randomBytes(24).toString("hex")}`;
}

export function hashShopToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function isShopTokenShape(token: string | undefined): boolean {
  return typeof token === "string" && token.startsWith(SHOP_TOKEN_PREFIX) && token.length >= 20;
}

export function hashesEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function findShopByToken(db: Db, token: string): Promise<ShopTokenRow | null> {
  if (!isShopTokenShape(token)) return null;
  const digest = hashShopToken(token);
  const [row] = await db
    .select({ genericId: genericMerchants.id, agentId: agents.id, stored: genericMerchants.shopTokenHash })
    .from(genericMerchants)
    .innerJoin(agents, eq(agents.genericMerchantId, genericMerchants.id))
    .where(and(eq(genericMerchants.shopTokenHash, digest), eq(agents.kind, "venue"), eq(agents.businessType, "generic")))
    .limit(1);
  if (!row?.stored || !hashesEqual(row.stored, digest)) return null;
  return { genericId: row.genericId, agentId: row.agentId };
}

export async function rotateShopToken(db: Db, genericId: string): Promise<string> {
  const plain = generateShopToken();
  await db
    .update(genericMerchants)
    .set({ shopTokenHash: hashShopToken(plain), updatedAt: new Date() })
    .where(eq(genericMerchants.id, genericId));
  return plain;
}
