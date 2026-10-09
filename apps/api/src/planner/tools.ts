/**
 * 给模型看的私人助理工具说明（C21a）。
 * 执行走 http-client，不碰商家内部代码。
 */

import type { ToolDefinition } from "@agent-code/agent-core";

import {
  createAssistantHttpClient,
  wrapMerchantDataPayload,
  type AssistantHttpClient,
} from "./http-client";
import {
  isAssistantChatSkill,
  isAssistantPlanActionSkill,
} from "./whitelist";

export const ASSISTANT_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "discover",
    description: "读取平台入口列表（/.well-known/agent.json）并可选再读商场 Agent Card。",
    inputSchema: {
      type: "object",
      properties: {
        include_mall_card: {
          type: "boolean",
          description: "为 true 时顺带读取第一个商场的 Card",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "search_merchants",
    description: "在指定商场 Agent 上搜索商家（餐厅/影院）。",
    inputSchema: {
      type: "object",
      required: ["mall_agent_id"],
      properties: {
        mall_agent_id: { type: "string", minLength: 1 },
        type: { type: "string", enum: ["restaurant", "cinema"] },
        tags: { type: "array", items: { type: "string" } },
        keyword: { type: "string" },
        at: { type: "string", description: "ISO 时间，判断是否营业" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_card",
    description: "读取某个 Agent 的公开 Card。",
    inputSchema: {
      type: "object",
      required: ["agent_id"],
      properties: {
        agent_id: { type: "string", minLength: 1 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "walking_minutes",
    description: "查询商场内两家店之间的步行分钟数（不含真实地图）。",
    inputSchema: {
      type: "object",
      required: ["mall_agent_id", "from_merchant_id", "to_merchant_id"],
      properties: {
        mall_agent_id: { type: "string", minLength: 1 },
        from_merchant_id: { type: "string", minLength: 1 },
        to_merchant_id: { type: "string", minLength: 1 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "call_skill",
    description:
      "调用某商家/商场的公开能力。仅限私人助理白名单内的能力名；名单外会在本地拦下。",
    inputSchema: {
      type: "object",
      required: ["agent_id", "skill"],
      properties: {
        agent_id: { type: "string", minLength: 1 },
        skill: { type: "string", minLength: 1, maxLength: 64 },
        arguments: { type: "object" },
      },
      additionalProperties: false,
    },
  },
];

export type AssistantToolContext = {
  client: AssistantHttpClient;
};

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore
  }
  return {};
}

function parseAgentIdFromCardUrl(cardUrl: string): string | null {
  const match = cardUrl.match(/\/api\/agents\/([^/]+)\/card/);
  return match?.[1] ?? null;
}

export async function runAssistantTool(
  name: string,
  argumentsJson: string,
  ctx: AssistantToolContext,
): Promise<{ content: string; blockedLocally?: boolean }> {
  const args = parseArgs(argumentsJson);

  if (name === "discover") {
    const discovery = await ctx.client.discover();
    if (discovery.status !== 200) {
      return { content: JSON.stringify({ error: "discover_failed", status: discovery.status }) };
    }
    const agents =
      (
        discovery.body as {
          agents?: Array<{ name: string; card: string; business_type?: string }>;
        }
      ).agents ?? [];
    let mallCard: unknown = null;
    if (args.include_mall_card === true) {
      const mall = agents.find((a) => a.business_type === "mall");
      const mallId = mall ? parseAgentIdFromCardUrl(mall.card) : null;
      if (mallId) {
        const card = await ctx.client.getCard(mallId);
        mallCard = card.body;
      }
    }
    return {
      content: wrapMerchantDataPayload("平台入口", { agents, mall_card: mallCard }),
    };
  }

  if (name === "get_card") {
    const agentId = String(args.agent_id ?? "");
    const card = await ctx.client.getCard(agentId);
    return {
      content: wrapMerchantDataPayload("Agent Card", { status: card.status, body: card.body }),
    };
  }

  if (name === "search_merchants") {
    const mallAgentId = String(args.mall_agent_id ?? "");
    const { mall_agent_id: _m, ...rest } = args;
    const result = await ctx.client.searchMerchants(mallAgentId, rest);
    return {
      content: wrapMerchantDataPayload("商场商家列表", {
        status: result.status,
        body: result.body,
      }),
    };
  }

  if (name === "walking_minutes") {
    const result = await ctx.client.walkingMinutes(String(args.mall_agent_id ?? ""), {
      from_merchant_id: String(args.from_merchant_id ?? ""),
      to_merchant_id: String(args.to_merchant_id ?? ""),
    });
    return {
      content: wrapMerchantDataPayload("步行时间", { status: result.status, body: result.body }),
    };
  }

  if (name === "call_skill") {
    const skill = String(args.skill ?? "");
    // C21g：聊天只读；写类能力本地拦下，不发 HTTP
    if (isAssistantPlanActionSkill(skill) || !isAssistantChatSkill(skill)) {
      const writeBlocked = isAssistantPlanActionSkill(skill);
      return {
        content: JSON.stringify({
          error: writeBlocked ? "skill_write_blocked_in_chat" : "skill_not_allowed_locally",
          skill,
          message: writeBlocked
            ? "聊天里不能订位、锁座、取消或退票；要订位请在方案页点按钮。未发 HTTP"
            : "该能力不在私人助理聊天白名单，未发 HTTP",
        }),
        blockedLocally: true,
      };
    }
    const agentId = String(args.agent_id ?? "");
    const skillArgs =
      args.arguments && typeof args.arguments === "object" && !Array.isArray(args.arguments)
        ? (args.arguments as Record<string, unknown>)
        : {};
    const result = await ctx.client.callSkill(agentId, skill, skillArgs);
    return {
      content: wrapMerchantDataPayload(`商家能力 ${skill}`, {
        status: result.status,
        body: result.body,
      }),
    };
  }

  return { content: JSON.stringify({ error: "unknown_tool", name }) };
}

export function buildAssistantHttpClient(options: {
  apiBaseUrl: string;
  clientToken: string;
  traceId: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  onSkillCall?: (info: { skill: string; agentId: string; attempt: number }) => void;
}): AssistantHttpClient {
  return createAssistantHttpClient(options);
}
