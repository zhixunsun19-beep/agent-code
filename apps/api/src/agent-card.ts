import { agents, restaurants, tables, type Db } from "@agent-code/db";
import { and, count, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { listExternalSkillsForCard } from "./external-skills";

export const AGENT_CARD_VERSION = "1.0.0";

export type AgentCardOptions = {
  db: Db;
  /** Card / 平台入口里写的 API 根地址，无尾斜杠 */
  apiBaseUrl: string;
};

type VenueAgentRow = {
  agentId: string;
  agentName: string;
  agentStatus: "active" | "disabled";
  agentKind: "table" | "venue";
  restaurantId: string;
  restaurantName: string;
  address: string;
  openingHours: Record<string, string> | null;
  isOpen: boolean;
};

async function loadVenueAgent(db: Db, agentId: string): Promise<VenueAgentRow | null> {
  const [row] = await db
    .select({
      agentId: agents.id,
      agentName: agents.name,
      agentStatus: agents.status,
      agentKind: agents.kind,
      restaurantId: restaurants.id,
      restaurantName: restaurants.name,
      address: restaurants.address,
      openingHours: restaurants.openingHours,
      isOpen: restaurants.isOpen,
    })
    .from(agents)
    .innerJoin(restaurants, eq(restaurants.id, agents.restaurantId))
    .where(eq(agents.id, agentId))
    .limit(1);

  return row ?? null;
}

async function countTables(db: Db, restaurantId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(tables)
    .where(eq(tables.restaurantId, restaurantId));
  return Number(row?.value ?? 0);
}

/** 门店 Agent 的对外 Card（实时从库生成） */
export async function buildAgentCard(
  db: Db,
  agentId: string,
  apiBaseUrl: string,
): Promise<Record<string, unknown> | null> {
  const row = await loadVenueAgent(db, agentId);
  if (!row) {
    return null;
  }

  // 桌位 Agent、停用门店 Agent → 不对外
  if (row.agentKind !== "venue" || row.agentStatus !== "active") {
    return null;
  }

  const base = apiBaseUrl.replace(/\/$/, "");
  const skills = listExternalSkillsForCard();
  const tableCount = await countTables(db, row.restaurantId);

  return {
    name: `${row.restaurantName} Agent`,
    description: `${row.restaurantName} 的门店服务 Agent：可查菜单、推荐、问答，并可发起订位（需真人确认）。`,
    address: row.address,
    opening_hours: row.openingHours,
    is_open: row.isOpen,
    table_count: tableCount,
    skills,
    // 调用地址模板；具体能力名见 skills[].name
    url: `${base}/api/agents/${row.agentId}/skills/{skill}`,
    authentication: {
      schemes: ["Bearer"],
      description: "向商家申请外部调用凭证，请求头 Authorization: Bearer <token>",
    },
    version: AGENT_CARD_VERSION,
    // 对齐 A2A AgentCard 常见字段名（本包不实现 JSON-RPC）
    protocol: "agent-code-external-skills/v1",
  };
}

export function registerAgentCardRoutes(app: FastifyInstance, options: AgentCardOptions): void {
  const { db, apiBaseUrl } = options;
  const base = apiBaseUrl.replace(/\/$/, "");

  /** 平台入口：所有启用中的门店 Agent */
  app.get("/.well-known/agent.json", async () => {
    const rows = await db
      .select({
        id: agents.id,
        restaurantName: restaurants.name,
      })
      .from(agents)
      .innerJoin(restaurants, eq(restaurants.id, agents.restaurantId))
      .where(and(eq(agents.kind, "venue"), eq(agents.status, "active")));

    return {
      name: "Agent Code",
      description: "餐厅门店 Agent 发现入口。列出启用中的门店 Agent 及其 Agent Card 地址。",
      version: AGENT_CARD_VERSION,
      agents: rows.map((row) => ({
        name: `${row.restaurantName} Agent`,
        card: `${base}/api/agents/${row.id}/card`,
      })),
    };
  });

  app.get<{ Params: { agentId: string } }>(
    "/api/agents/:agentId/card",
    {
      schema: {
        params: {
          type: "object",
          required: ["agentId"],
          additionalProperties: false,
          properties: { agentId: { type: "string", format: "uuid" } },
        },
      },
    },
    async (request, reply) => {
      const card = await buildAgentCard(db, request.params.agentId, base);
      if (!card) {
        reply.code(404).send({ error: "agent_not_found" });
        return;
      }

      return card;
    },
  );
}
