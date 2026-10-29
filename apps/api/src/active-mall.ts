/**
 * C37a：当前启用商场。单商场试点，不提供多商场切换。
 * 运行时读 ACTIVE_MALL_ID（合法 uuid），否则用种子商场 id。
 * 展示名 / 导览 Agent 一律从库里读，不要写死「华新商场」。
 */

import { agents, DEFAULT_MALL_WALKING_CONFIG, malls, type Db } from "@agent-code/db";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { normalizeWalkingConfig } from "./mall-walking";

/** 种子启用商场龙湖·北城天街（写入种子 / 缺省 ACTIVE_MALL_ID） */
export const DEFAULT_ACTIVE_MALL_ID = "a2000000-0000-4000-8000-000000000001";
/** 种子商场导览 Agent（写入种子；运行时请 loadActiveMallAgentId） */
export const SEED_MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function resolveActiveMallId(env: Record<string, string | undefined> = process.env): string {
  const raw = env.ACTIVE_MALL_ID?.trim() ?? "";
  if (raw && UUID_RE.test(raw)) return raw;
  return DEFAULT_ACTIVE_MALL_ID;
}

export type ActiveMallPublic = {
  id: string;
  name: string;
  address: string;
  description: string;
  opening_hours: Record<string, string> | null;
  is_enabled: boolean;
  agent_id: string | null;
  walking_config: { same_floor_minutes: number; per_floor_minutes: number };
};

export async function loadActiveMall(
  db: Db,
  mallId: string = resolveActiveMallId(),
): Promise<ActiveMallPublic | null> {
  const [row] = await db
    .select({
      id: malls.id,
      name: malls.name,
      address: malls.address,
      description: malls.description,
      openingHours: malls.openingHours,
      isEnabled: malls.isEnabled,
      walkingConfig: malls.walkingConfig,
    })
    .from(malls)
    .where(eq(malls.id, mallId))
    .limit(1);
  if (!row) return null;
  const [agent] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.mallId, mallId),
        eq(agents.kind, "venue"),
        eq(agents.businessType, "mall"),
        eq(agents.status, "active"),
      ),
    )
    .limit(1);
  return {
    id: row.id,
    name: row.name,
    address: row.address,
    description: row.description,
    opening_hours: row.openingHours,
    is_enabled: row.isEnabled,
    agent_id: agent?.id ?? null,
    walking_config: normalizeWalkingConfig(row.walkingConfig ?? DEFAULT_MALL_WALKING_CONFIG),
  };
}

export async function loadActiveMallAgentId(
  db: Db,
  mallId: string = resolveActiveMallId(),
): Promise<string | null> {
  const mall = await loadActiveMall(db, mallId);
  return mall?.agent_id ?? null;
}

/** 公开：3002 / 3003 绑当前启用商场，不要求 token */
export function registerActiveMallPublicRoutes(app: FastifyInstance, db: Db): void {
  app.get("/api/mall/active", async (_request, reply) => {
    const mall = await loadActiveMall(db);
    if (!mall) {
      reply.code(404).send({ error: "mall_not_found" });
      return;
    }
    reply.send({ mall });
  });
}
