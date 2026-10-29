/**
 * C37c：运营口令（ADMIN_TOKEN / MALL_OPS_TOKEN）与店主 shop_token 分流。
 */
import type { FastifyRequest } from "fastify";

import { extractBearerToken, isAdminTokenValid } from "./auth";
import { findShopByToken, type MallAuth } from "./shop-token";
import type { Db } from "@agent-code/db";

export type { MallAuth };

declare module "fastify" {
  interface FastifyRequest {
    mallAuth?: MallAuth;
  }
}

export function isOpsToken(
  received: string | undefined,
  adminToken: string,
  mallOpsToken: string,
): boolean {
  if (isAdminTokenValid(received, adminToken)) return true;
  if (mallOpsToken && isAdminTokenValid(received, mallOpsToken)) return true;
  return false;
}

function pathOnly(url: string): string {
  return url.split("?")[0] ?? "";
}

/** 店主口令允许碰的路径（仍只能改自己的店，发布在 handler 里 403） */
export function isShopSelfPath(method: string, url: string): boolean {
  const p = pathOnly(url);
  if (/\/mall\/shop\/me$/.test(p) && method === "GET") return true;
  if (/\/mall\/shop-onboard\/rules$/.test(p) && method === "GET") return true;
  if (/\/mall\/shop-onboard\/[0-9a-fA-F-]{36}$/.test(p) && (method === "GET" || method === "PATCH")) {
    return true;
  }
  if (/\/mall\/shop-onboard\/[0-9a-fA-F-]{36}\/submit$/.test(p) && method === "POST") {
    return true;
  }
  if (/\/mall\/generic-merchants\/[0-9a-fA-F-]{36}\/(publish|unpublish)$/.test(p) && method === "POST") {
    return true;
  }
  return false;
}

export async function resolveMallAuth(
  request: FastifyRequest,
  db: Db,
  adminToken: string,
  mallOpsToken: string,
): Promise<MallAuth | null> {
  const header = request.headers.authorization;
  const token = typeof header === "string" ? extractBearerToken(header) : undefined;
  if (isOpsToken(token, adminToken, mallOpsToken)) return { role: "ops" };
  if (token && isShopSelfPath(request.method, request.url)) {
    const shop = await findShopByToken(db, token);
    if (shop) return { role: "shop", genericId: shop.genericId, agentId: shop.agentId };
  }
  return null;
}

export function shopOwnsAgent(auth: MallAuth | undefined, agentId: string): boolean {
  return auth?.role === "shop" && auth.agentId === agentId;
}
