/**
 * C26c：店铺 Agent 头像状态（公开、只读、限速、批量）。
 *
 * GET /api/agents/status?ids=<id1>,<id2>,...  →  { statuses: [{ agent_id, state }] }
 * - state ∈ idle | thinking | speaking | offline，**只有这两个字段**，不含订单 / 顾客 / 凭证 / 电话 / 调用参数。
 * - 一次最多 50 个 id，超过 400 too_many_ids；不是合法 uuid 的忽略。
 * - 不存在、或不是「商场里可被发现的餐厅/影院店铺」的 id 一律不返回（也不报错），防止探测。
 * - 限速：按真实客户端 IP（request.ip）分桶，每 IP 每分钟 120 次；超限 429。
 *   buildApp 默认不信任 X-Forwarded-For（伪造无效）；服务入口（index.ts）默认只信任回环对端，
 *   即经本机 Next 转发时才采用该头，所以不同用户各用各的额度。
 * - 不进聊天工具白名单：模型不能调它。
 */
import { agents, cinemas, genericMerchants, restaurants, type Db } from "@agent-code/db";
import { and, eq, inArray, isNotNull } from "drizzle-orm";

import { GENERIC_PUBLISHED } from "./generic-published";
import type { FastifyInstance } from "fastify";

import type { AgentActivityTracker } from "./agent-activity";
import { createRateLimiter, type RateLimiter } from "./external-rate-limit";
import { isMerchantOpenAt } from "./opening-at";

export const AGENT_STATUS_MAX_IDS = 50;
export const AGENT_STATUS_RATE_LIMIT_PER_MINUTE = 120;

export type AgentAvatarState = "idle" | "thinking" | "speaking" | "offline";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AgentStatusOptions = {
  db: Db;
  activity: AgentActivityTracker;
  rateLimiter?: RateLimiter;
  now?: () => Date;
};

export function registerAgentStatusRoutes(app: FastifyInstance, options: AgentStatusOptions): void {
  const { db, activity } = options;
  const limiter =
    options.rateLimiter ?? createRateLimiter({ limit: AGENT_STATUS_RATE_LIMIT_PER_MINUTE });
  const now = options.now ?? (() => new Date());

  app.get<{ Querystring: { ids: string } }>(
    "/api/agents/status",
    {
      schema: {
        querystring: {
          type: "object",
          required: ["ids"],
          additionalProperties: true,
          properties: { ids: { type: "string", minLength: 1, maxLength: 4000 } },
        },
      },
    },
    async (request, reply) => {
      if (!limiter.tryConsume(request.ip)) {
        reply.code(429).send({ error: "rate_limited" });
        return;
      }

      const raw = request.query.ids.split(",").map((part) => part.trim());
      if (raw.length > AGENT_STATUS_MAX_IDS) {
        reply.code(400).send({ error: "too_many_ids" });
        return;
      }
      const ids = [...new Set(raw.filter((id) => UUID_RE.test(id)).map((id) => id.toLowerCase()))];
      if (ids.length === 0) {
        reply.header("cache-control", "no-store").send({ statuses: [] });
        return;
      }

      const rows = await db
        .select({
          id: agents.id,
          status: agents.status,
          businessType: agents.businessType,
          restaurantIsOpen: restaurants.isOpen,
          restaurantHours: restaurants.openingHours,
          cinemaIsOpen: cinemas.isOpen,
          cinemaHours: cinemas.openingHours,
          genericIsOpen: genericMerchants.isOpen,
          genericHours: genericMerchants.openingHours,
        })
        .from(agents)
        .leftJoin(restaurants, eq(restaurants.id, agents.restaurantId))
        .leftJoin(cinemas, eq(cinemas.id, agents.cinemaId))
        .leftJoin(genericMerchants, eq(genericMerchants.id, agents.genericMerchantId))
        .where(
          and(
            inArray(agents.id, ids),
            eq(agents.kind, "venue"),
            inArray(agents.businessType, ["restaurant", "cinema", "generic"]),
            isNotNull(agents.mallId),
            eq(agents.discoverableInMall, true),
            GENERIC_PUBLISHED,
          ),
        );

      const at = now();
      const byId = new Map<string, AgentAvatarState>();
      for (const row of rows) {
        let isOpenFlag = false;
        let hours: Record<string, string> | null = null;
        if (row.businessType === "restaurant") {
          isOpenFlag = row.restaurantIsOpen ?? false;
          hours = row.restaurantHours;
        } else if (row.businessType === "cinema") {
          isOpenFlag = row.cinemaIsOpen ?? false;
          hours = row.cinemaHours;
        } else {
          isOpenFlag = row.genericIsOpen ?? false;
          hours = row.genericHours;
        }
        const open = isMerchantOpenAt({
          isOpen: isOpenFlag,
          openingHours: hours,
          at,
        });
        // 优先级：offline > thinking > speaking > idle
        byId.set(row.id, row.status !== "active" || !open ? "offline" : activity.get(row.id));
      }

      const statuses = ids
        .filter((id) => byId.has(id))
        .map((id) => ({ agent_id: id, state: byId.get(id)! }));
      reply.header("cache-control", "no-store").send({ statuses });
    },
  );
}
