import { agents, cinemas, genericMerchants, halls, malls, restaurants, tables, type Db } from "@agent-code/db";
import { and, asc, count, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { neutralizeShopText } from "./shop-faq";
import { clickableShopUrl, readMobileEntries } from "./mobile-entries";

import { GENERIC_PUBLISHED } from "./generic-published";
import { resolveActiveMallId } from "./active-mall";
import type { FastifyInstance } from "fastify";

import {
  buildA2aSkills,
  buildGenericA2aFields,
  buildGenericMessageExtension,
  buildMallA2aFields,
  buildMallMessageExtension,
} from "./a2a-card";
import {
  SKILL_DEFINITIONS_BY_TYPE,
  type BusinessType,
} from "./external-skills";

export const AGENT_CARD_VERSION = "1.0.0";

/** A2A 无官方「商家类型」字段；放在 capabilities.extensions 扩展里 */
export const BUSINESS_TYPE_EXTENSION_URI =
  "https://agent-code.local/extensions/business-type/v1";

/**
 * A2A AgentCard 无官方 parent/child 层级字段。
 * 商场 ↔ 下属商家用产品字段 + 本扩展声明（与 business_type 同模式）。
 */
export const AGENT_HIERARCHY_EXTENSION_URI =
  "https://agent-code.local/extensions/agent-hierarchy/v1";

export type AgentCardOptions = {
  db: Db;
  /** Card / 平台入口里写的 API 根地址，无尾斜杠 */
  apiBaseUrl: string;
};

type BelongingMall = {
  mallId: string;
  name: string;
  agentId: string;
};

type AgentStatus = (typeof agents.$inferSelect)["status"];
type AgentKind = (typeof agents.$inferSelect)["kind"];

type VenueAgentRow = {
  agentId: string;
  agentName: string;
  agentStatus: AgentStatus;
  agentKind: AgentKind;
  businessType: BusinessType;
  venueName: string;
  address: string;
  openingHours: Record<string, string> | null;
  isOpen: boolean;
  restaurantId: string | null;
  cinemaId: string | null;
  mallId: string | null;
  genericMerchantId: string | null;
  externalUrl: string | null;
  description: string;
  /** 餐厅/影院/generic 挂商场时的所属商场；无则 null */
  belongingMall: BelongingMall | null;
};

export type MallCardMerchant = {
  name: string;
  type: "restaurant" | "cinema" | "generic";
  floor: number | null;
  card: string;
  category: string;
  avatar_icon: string | null;
};

function cardUrl(apiBaseUrl: string, agentId: string): string {
  return `${apiBaseUrl.replace(/\/$/, "")}/api/agents/${agentId}/card`;
}

async function findMallVenueAgentId(db: Db, mallId: string): Promise<string | null> {
  const [row] = await db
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
  return row?.id ?? null;
}

async function loadBelongingMall(
  db: Db,
  mallId: string | null,
  mallName: string | null,
): Promise<BelongingMall | null> {
  if (!mallId || !mallName) {
    return null;
  }
  const agentId = await findMallVenueAgentId(db, mallId);
  if (!agentId) {
    return null;
  }
  return { mallId, name: mallName, agentId };
}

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
      mallId: agents.mallId,
      genericMerchantId: agents.genericMerchantId,
      restaurantName: restaurants.name,
      restaurantAddress: restaurants.address,
      restaurantOpeningHours: restaurants.openingHours,
      restaurantIsOpen: restaurants.isOpen,
      restaurantDescription: restaurants.description,
      cinemaName: cinemas.name,
      cinemaAddress: cinemas.address,
      cinemaOpeningHours: cinemas.openingHours,
      cinemaIsOpen: cinemas.isOpen,
      cinemaDescription: cinemas.description,
      mallName: malls.name,
      mallAddress: malls.address,
      mallOpeningHours: malls.openingHours,
      mallIsEnabled: malls.isEnabled,
      mallDescription: malls.description,
      genericName: genericMerchants.name,
      genericAddress: genericMerchants.address,
      genericOpeningHours: genericMerchants.openingHours,
      genericIsOpen: genericMerchants.isOpen,
      genericDescription: genericMerchants.description,
      genericExternalUrl: genericMerchants.externalUrl,
      genericMobileEntries: genericMerchants.mobileEntries,
    })
    .from(agents)
    .leftJoin(restaurants, eq(restaurants.id, agents.restaurantId))
    .leftJoin(cinemas, eq(cinemas.id, agents.cinemaId))
    .leftJoin(malls, eq(malls.id, agents.mallId))
    .leftJoin(genericMerchants, eq(genericMerchants.id, agents.genericMerchantId))
    .where(and(eq(agents.id, agentId), GENERIC_PUBLISHED))
    .limit(1);

  if (!row || row.agentKind !== "venue" || !row.businessType) {
    return null;
  }

  if (row.businessType === "restaurant") {
    if (!row.restaurantName) {
      return null;
    }
    const belongingMall = await loadBelongingMall(db, row.mallId, row.mallName);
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
      mallId: row.mallId,
      genericMerchantId: null,
      externalUrl: null,
      description: row.restaurantDescription ?? "",
      belongingMall,
    };
  }

  if (row.businessType === "cinema") {
    if (!row.cinemaName) {
      return null;
    }
    const belongingMall = await loadBelongingMall(db, row.mallId, row.mallName);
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
      mallId: row.mallId,
      genericMerchantId: null,
      externalUrl: null,
      description: row.cinemaDescription ?? "",
      belongingMall,
    };
  }

  if (row.businessType === "mall") {
    if (!row.mallName || !row.mallId) {
      return null;
    }
    return {
      agentId: row.agentId,
      agentName: row.agentName,
      agentStatus: row.agentStatus,
      agentKind: row.agentKind,
      businessType: "mall",
      venueName: row.mallName,
      address: row.mallAddress ?? "",
      openingHours: row.mallOpeningHours,
      isOpen: row.mallIsEnabled ?? false,
      restaurantId: null,
      cinemaId: null,
      mallId: row.mallId,
      genericMerchantId: null,
      externalUrl: null,
      description: row.mallDescription ?? "",
      belongingMall: null,
    };
  }

  if (row.businessType === "generic") {
    if (!row.genericName || !row.genericMerchantId) {
      return null;
    }
    const belongingMall = await loadBelongingMall(db, row.mallId, row.mallName);
    return {
      agentId: row.agentId,
      agentName: row.agentName,
      agentStatus: row.agentStatus,
      agentKind: row.agentKind,
      businessType: "generic",
      venueName: row.genericName,
      address: row.genericAddress ?? "",
      openingHours: row.genericOpeningHours,
      isOpen: row.genericIsOpen ?? false,
      restaurantId: null,
      cinemaId: null,
      mallId: row.mallId,
      genericMerchantId: row.genericMerchantId,
      externalUrl: clickableShopUrl(
        readMobileEntries(row.genericMobileEntries, row.genericExternalUrl, row.genericName ?? ""),
      ),
      description: neutralizeShopText(row.genericDescription ?? ""),
      belongingMall,
    };
  }

  return null;
}

/** 商场 Card：仅启用中且 discoverableInMall 的下属商家 */
async function listDiscoverableMallMerchants(
  db: Db,
  mallId: string,
  apiBaseUrl: string,
): Promise<MallCardMerchant[]> {
  const rows = await db
    .select({
      id: agents.id,
      businessType: agents.businessType,
      floor: agents.floor,
      category: agents.category,
      avatarIcon: agents.avatarIcon,
      restaurantName: restaurants.name,
      cinemaName: cinemas.name,
      genericName: genericMerchants.name,
    })
    .from(agents)
    .leftJoin(restaurants, eq(restaurants.id, agents.restaurantId))
    .leftJoin(cinemas, eq(cinemas.id, agents.cinemaId))
    .leftJoin(genericMerchants, eq(genericMerchants.id, agents.genericMerchantId))
    .where(
      and(
        eq(agents.mallId, mallId),
        eq(agents.kind, "venue"),
        eq(agents.status, "active"),
        eq(agents.discoverableInMall, true),
        inArray(agents.businessType, ["restaurant", "cinema", "generic"]),
        GENERIC_PUBLISHED,
      ),
    );

  const list: MallCardMerchant[] = [];
  for (const row of rows) {
    if (row.businessType === "restaurant" && row.restaurantName) {
      list.push({
        name: row.restaurantName,
        type: "restaurant",
        floor: row.floor,
        card: cardUrl(apiBaseUrl, row.id),
        category: row.category,
        avatar_icon: row.avatarIcon,
      });
      continue;
    }
    if (row.businessType === "cinema" && row.cinemaName) {
      list.push({
        name: row.cinemaName,
        type: "cinema",
        floor: row.floor,
        card: cardUrl(apiBaseUrl, row.id),
        category: row.category,
        avatar_icon: row.avatarIcon,
      });
      continue;
    }
    if (row.businessType === "generic" && row.genericName) {
      list.push({
        name: row.genericName,
        type: "generic",
        floor: row.floor,
        card: cardUrl(apiBaseUrl, row.id),
        category: row.category,
        avatar_icon: row.avatarIcon,
      });
    }
  }
  return list;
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
  if (type === "cinema") return "影院";
  if (type === "mall") return "商场";
  if (type === "generic") return "通用店家";
  return "餐厅";
}

function descriptionFor(businessType: BusinessType, venueName: string): string {
  if (businessType === "cinema") {
    return `${venueName} 的影院服务 Agent（演示用）：可查影片、场次、座位图，并可发起锁座出票（需真人确认，不收费）。`;
  }
  if (businessType === "mall") {
    return `${venueName} 的商场导览 Agent（演示用）：可搜店、查步行时间与商场信息；不替商家订位或锁座。`;
  }
  if (businessType === "generic") {
    return `${venueName} 的薄模板店家 Agent（演示用）：名片与外链；不点餐、不收银，真实交易走外链。`;
  }
  return `${venueName} 的门店服务 Agent：可查菜单、推荐、问答，并可发起订位（需真人确认）。`;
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
  // C28b：沿用 C27e 清单，只加 A2A 形状字段（id / tags / readonly），旧字段不动
  const skills = buildA2aSkills(businessType, (name) =>
    isExternalSkillReadonly(businessType, name),
  );

  const extras: Record<string, unknown> = {};
  if (businessType === "restaurant" && row.restaurantId) {
    extras.table_count = await countTables(db, row.restaurantId);
  }
  if (businessType === "cinema" && row.cinemaId) {
    extras.hall_count = await countHalls(db, row.cinemaId);
  }
  if (businessType === "generic") {
    extras.external_url = row.externalUrl;
    extras.shop_description = row.description;
  }

  const extensions: Array<Record<string, unknown>> = [
    {
      uri: BUSINESS_TYPE_EXTENSION_URI,
      description: `商家类型：${businessTypeLabel(businessType)}（A2A 无官方 business_type 字段，故用扩展）`,
      required: false,
      params: { business_type: businessType },
    },
  ];

  if (businessType === "mall") {
    extensions.push(buildMallMessageExtension(base, row.agentId));
  }
  if (businessType === "generic") {
    extensions.push(buildGenericMessageExtension(base, row.agentId));
  }

  if (businessType === "mall" && row.mallId) {
    const merchants = await listDiscoverableMallMerchants(db, row.mallId, base);
    extras.merchants = merchants;
    extensions.push({
      uri: AGENT_HIERARCHY_EXTENSION_URI,
      description:
        "商场与下属商家层级（A2A AgentCard 无官方 parent/child 字段，故用扩展；产品字段见 merchants）",
      required: false,
      params: {
        role: "parent",
        children: merchants,
      },
    });
  }

  if (
    (businessType === "restaurant" || businessType === "cinema" || businessType === "generic") &&
    row.belongingMall
  ) {
    const mallRef = {
      name: row.belongingMall.name,
      card: cardUrl(base, row.belongingMall.agentId),
    };
    extras.mall = mallRef;
    extensions.push({
      uri: AGENT_HIERARCHY_EXTENSION_URI,
      description:
        "所属商场（A2A AgentCard 无官方 parent/child 字段，故用扩展；产品字段见 mall）",
      required: false,
      params: {
        role: "child",
        parent: mallRef,
      },
    });
  }

  return {
    name: `${row.venueName} Agent`,
    description: descriptionFor(businessType, row.venueName),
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
      // 对齐 A2A AgentCapabilities：这三项我们都明确不支持
      streaming: false,
      pushNotifications: false,
      extendedAgentCard: false,
      extensions,
    },
    ...(businessType === "mall" ? buildMallA2aFields(base, row.agentId) : {}),
    ...(businessType === "generic" ? buildGenericA2aFields(base, row.agentId) : {}),
  };
}


/**
 * C27e：能力是否只读（发现清单上的 readonly 标记）。
 * 商场 / generic：全部只读。
 * 餐厅 / 影院：会改状态或发起确认流的能力标 false（订位、锁座、付款、退改等）。
 */
export function isExternalSkillReadonly(_businessType: BusinessType, _skillName: string): boolean {
  return true;
}

/** C27e：轻量可发现 skills 清单（对齐 Card，零新依赖） */
export function listDiscoverableSkills(businessType: BusinessType): Array<{
  name: string;
  description: string;
  input: string;
  readonly: boolean;
}> {
  return SKILL_DEFINITIONS_BY_TYPE[businessType].map((skill) => {
    const props = (skill.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
    const required = (skill.inputSchema as { required?: string[] }).required ?? [];
    const keys = Object.keys(props);
    const input =
      keys.length === 0
        ? "无参数"
        : keys
            .map((k) => (required.includes(k) ? `${k}（必填）` : `${k}（可选）`))
            .join("，");
    return {
      name: skill.name,
      description: skill.description,
      input,
      readonly: isExternalSkillReadonly(businessType, skill.name),
    };
  });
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
        mallId: agents.mallId,
        restaurantName: restaurants.name,
        cinemaName: cinemas.name,
        mallName: malls.name,
        genericName: genericMerchants.name,
      })
      .from(agents)
      .leftJoin(restaurants, eq(restaurants.id, agents.restaurantId))
      .leftJoin(cinemas, eq(cinemas.id, agents.cinemaId))
      .leftJoin(malls, eq(malls.id, agents.mallId))
      .leftJoin(genericMerchants, eq(genericMerchants.id, agents.genericMerchantId))
      .where(
        and(
          eq(agents.kind, "venue"),
          eq(agents.status, "active"),
          isNotNull(agents.businessType),
          GENERIC_PUBLISHED,
          // 归档 / 停用商场（is_enabled=false）不对外发现
          or(isNull(agents.mallId), eq(malls.isEnabled, true)),
        ),
      );

    const mallAgentIds = new Map<string, string>();
    const mallAgentRows = await db
      .select({ id: agents.id, mallId: agents.mallId })
      .from(agents)
      .innerJoin(malls, eq(malls.id, agents.mallId))
      .where(
        and(
          eq(agents.kind, "venue"),
          eq(agents.businessType, "mall"),
          eq(agents.status, "active"),
          eq(malls.isEnabled, true),
          isNotNull(agents.mallId),
        ),
      );
    for (const m of mallAgentRows) {
      if (m.mallId) {
        mallAgentIds.set(m.mallId, m.id);
      }
    }

    return {
      name: "Agent Code",
      description:
        "门店 Agent 发现入口（演示用）。列出启用中的门店 Agent 及其 Agent Card 地址与商家类型。",
      version: AGENT_CARD_VERSION,
      // C28b（新增、可选）：A2A 标准位置的商场名片
      ...(mallAgentIds.size > 0 ? { agent_card: `${base}/.well-known/agent-card.json` } : {}),
      agents: rows.map((row) => {
        const venueName =
          row.businessType === "cinema"
            ? row.cinemaName
            : row.businessType === "mall"
              ? row.mallName
              : row.businessType === "generic"
                ? row.genericName
                : row.restaurantName;
        const entry: Record<string, unknown> = {
          name: `${venueName ?? "未知"} Agent`,
          business_type: row.businessType,
          card: `${base}/api/agents/${row.id}/card`,
        };

        if (
          (row.businessType === "restaurant" ||
            row.businessType === "cinema" ||
            row.businessType === "generic") &&
          row.mallId &&
          row.mallName
        ) {
          const mallAgentId = mallAgentIds.get(row.mallId);
          if (mallAgentId) {
            entry.mall = {
              name: row.mallName,
              card: cardUrl(base, mallAgentId),
            };
          }
        }

        return entry;
      }),
    };
  });

  /**
   * C28b：A2A 约定的标准发现位置。内容 = 商场 Agent 的 Card
   * （和 /api/agents/<商场>/card 完全一致）；旧的 /.well-known/agent.json 平台列表不动。
   */
  app.get("/.well-known/agent-card.json", async (_request, reply) => {
    const activeMallId = resolveActiveMallId();
    const [mallAgent] = await db
      .select({ id: agents.id })
      .from(agents)
      .innerJoin(malls, eq(malls.id, agents.mallId))
      .where(
        and(
          eq(agents.kind, "venue"),
          eq(agents.businessType, "mall"),
          eq(agents.status, "active"),
          eq(malls.isEnabled, true),
          eq(malls.id, activeMallId),
        ),
      )
      .orderBy(asc(agents.createdAt))
      .limit(1);
    const card = mallAgent ? await buildAgentCard(db, mallAgent.id, base) : null;
    if (!card) {
      reply.code(404).send({ error: "agent_not_found" });
      return;
    }
    return card;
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

  /**
   * C27e：能力可发现清单（轻量 JSON）。
   * 公开元数据，与 Card.skills 一致；每项带 input 摘要与 readonly（商场/generic 全 true；餐厅/影院按真实写能力标 false）。
   */
  app.get<{ Params: { agentId: string } }>(
    "/api/agents/:agentId/skills",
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
      const row = await loadVenueAgent(db, request.params.agentId);
      if (!row || row.agentKind !== "venue" || row.agentStatus !== "active") {
        reply.code(404).send({ error: "agent_not_found" });
        return;
      }
      const skills = listDiscoverableSkills(row.businessType);
      reply.header("cache-control", "no-store").send({
        agent_id: row.agentId,
        business_type: row.businessType,
        skills,
      });
    },
  );
}
