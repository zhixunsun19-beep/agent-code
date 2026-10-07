import { agents, cinemas, halls, restaurants, tables, type Db } from "@agent-code/db";
import { and, count, eq, isNotNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import {
  listExternalSkillsForCard,
  type BusinessType,
} from "./external-skills";

export const AGENT_CARD_VERSION = "1.0.0";

/** A2A 无官方「商家类型」字段；放在 capabilities.extensions 扩展里 */
export const BUSINESS_TYPE_EXTENSION_URI =
  "https://agent-code.local/extensions/business-type/v1";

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
  businessType: BusinessType;
  venueName: string;
  address: string;
  openingHours: Record<string, string> | null;
  isOpen: boolean;
  restaurantId: string | null;
  cinemaId: string | null;
};

async function loadVenueAgent(db: Db, agentId: string): Promise<VenueAgentRow | null> {
  const [row] = await db
    .select({
      agentId: agents.id,
      agentName: agents.name,
      agentStatus: agents.status,
      agentKind: agents.kind,
      businessType: agents.businessType,
      restaurantId: agents.restaurantId,
      cinemaId: agents.cinemaId,
      restaurantName: restaurants.name,
      restaurantAddress: restaurants.address,
      restaurantOpeningHours: restaurants.openingHours,
      restaurantIsOpen: restaurants.isOpen,
      cinemaName: cinemas.name,
      cinemaAddress: cinemas.address,
      cinemaOpeningHours: cinemas.openingHours,
      cinemaIsOpen: cinemas.isOpen,
    })
    .from(agents)
    .leftJoin(restaurants, eq(restaurants.id, agents.restaurantId))
    .leftJoin(cinemas, eq(cinemas.id, agents.cinemaId))
    .where(eq(agents.id, agentId))
    .limit(1);

  if (!row || row.agentKind !== "venue" || !row.businessType) {
    return null;
  }

  if (row.businessType === "restaurant") {
    if (!row.restaurantName) {
      return null;
    }
    return {
      agentId: row.agentId,
      agentName: row.agentName,
      agentStatus: row.agentStatus,
      agentKind: row.agentKind,
      businessType: "restaurant",
      venueName: row.restaurantName,
      address: row.restaurantAddress ?? "",
      openingHours: row.restaurantOpeningHours,
      isOpen: row.restaurantIsOpen ?? false,
      restaurantId: row.restaurantId,
      cinemaId: null,
    };
  }

  if (!row.cinemaName) {
    return null;
  }
  return {
    agentId: row.agentId,
    agentName: row.agentName,
    agentStatus: row.agentStatus,
    agentKind: row.agentKind,
    businessType: "cinema",
    venueName: row.cinemaName,
    address: row.cinemaAddress ?? "",
    openingHours: row.cinemaOpeningHours,
    isOpen: row.cinemaIsOpen ?? false,
    restaurantId: null,
    cinemaId: row.cinemaId,
  };
}

async function countTables(db: Db, restaurantId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(tables)
    .where(eq(tables.restaurantId, restaurantId));
  return Number(row?.value ?? 0);
}

async function countHalls(db: Db, cinemaId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(halls)
    .where(eq(halls.cinemaId, cinemaId));
  return Number(row?.value ?? 0);
}

function businessTypeLabel(type: BusinessType): string {
  return type === "cinema" ? "影院" : "餐厅";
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

  const businessType = row.businessType;
  const base = apiBaseUrl.replace(/\/$/, "");
  const skills = listExternalSkillsForCard(businessType);

  const description =
    businessType === "cinema"
      ? `${row.venueName} 的影院服务 Agent（演示用）：可查影片、场次、座位图，并可发起锁座出票（需真人确认，不收费）。`
      : `${row.venueName} 的门店服务 Agent：可查菜单、推荐、问答，并可发起订位（需真人确认）。`;

  const extras: Record<string, unknown> = {};
  if (businessType === "restaurant" && row.restaurantId) {
    extras.table_count = await countTables(db, row.restaurantId);
  }
  if (businessType === "cinema" && row.cinemaId) {
    extras.hall_count = await countHalls(db, row.cinemaId);
  }

  return {
    name: `${row.venueName} Agent`,
    description,
    /** 商家类型（产品字段；A2A 无官方对应项，见 capabilities.extensions） */
    business_type: businessType,
    address: row.address,
    opening_hours: row.openingHours,
    is_open: row.isOpen,
    ...extras,
    skills,
    url: `${base}/api/agents/${row.agentId}/skills/{skill}`,
    authentication: {
      schemes: ["Bearer"],
      description: "向商家申请外部调用凭证，请求头 Authorization: Bearer <token>",
    },
    version: AGENT_CARD_VERSION,
    protocol: "agent-code-external-skills/v1",
    capabilities: {
      extensions: [
        {
          uri: BUSINESS_TYPE_EXTENSION_URI,
          description: `商家类型：${businessTypeLabel(businessType)}（A2A 无官方 business_type 字段，故用扩展）`,
          required: false,
          params: { business_type: businessType },
        },
      ],
    },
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
        businessType: agents.businessType,
        restaurantName: restaurants.name,
        cinemaName: cinemas.name,
      })
      .from(agents)
      .leftJoin(restaurants, eq(restaurants.id, agents.restaurantId))
      .leftJoin(cinemas, eq(cinemas.id, agents.cinemaId))
      .where(
        and(eq(agents.kind, "venue"), eq(agents.status, "active"), isNotNull(agents.businessType)),
      );

    return {
      name: "Agent Code",
      description:
        "门店 Agent 发现入口（演示用）。列出启用中的门店 Agent 及其 Agent Card 地址与商家类型。",
      version: AGENT_CARD_VERSION,
      agents: rows.map((row) => {
        const venueName =
          row.businessType === "cinema" ? row.cinemaName : row.restaurantName;
        return {
          name: `${venueName ?? "未知"} Agent`,
          business_type: row.businessType,
          card: `${base}/api/agents/${row.id}/card`,
        };
      }),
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
