/**
 * C28b：把商场 Agent Card 往 A2A（Agent2Agent）形状靠。
 *
 * 字段形状对照 A2A 规范 v1.0.0（https://a2a-protocol.org/latest/specification/ §4.4 AgentCard）。
 * 只学形状、零依赖、不引 SDK。哪些对齐 / 自研 / 形状相近，见 docs/agent-card.md 的「A2A 对照」表。
 * 规范里没核对到的字段（例如 securityRequirements 的具体写法、provider.url）一律不写。
 */

import {
  listExternalSkillsForCard,
  SKILL_DEFINITIONS_BY_TYPE,
  type BusinessType,
} from "./external-skills";

/** 对照的 A2A 规范版本（只写主.次，规范要求 Card 里不带补丁号） */
export const A2A_PROTOCOL_VERSION = "1.0";

/** 默认每凭证每分钟提问次数（C28c；可用环境变量 / buildApp 选项改） */
export const MESSAGE_SEND_DEFAULT_RATE_LIMIT = 30;
/** 提问文本上限（字） */
export const MESSAGE_SEND_MAX_CHARS = 200;

/** 自研扩展：商场只读文本问答入口 */
export const MALL_MESSAGE_EXTENSION_URI = "https://agent-code.local/extensions/mall-message-send/v1";
/** 自研扩展：薄店家只读文本问答入口（C30a；凭证勾选 ask 与商场相同） */
export const GENERIC_MESSAGE_EXTENSION_URI =
  "https://agent-code.local/extensions/generic-message-send/v1";

/** 商场 message:send 的基地址（A2A HTTP+JSON 绑定的 url；真实端点 = 基地址 + /message:send） */
export function messageInterfaceBase(apiBaseUrl: string, agentId: string): string {
  return `${apiBaseUrl.replace(/\/$/, "")}/api/agents/${agentId}`;
}

export function messageSendUrl(apiBaseUrl: string, agentId: string): string {
  return `${messageInterfaceBase(apiBaseUrl, agentId)}/message:send`;
}

export type A2ASkill = {
  /** A2A 必填：技能唯一 id（这里直接用能力名） */
  id: string;
  /** A2A 必填：人类可读名（这里同样用能力名，形状相近，不另起中文名） */
  name: string;
  description: string;
  /** A2A 必填：关键词 */
  tags: string[];
  examples?: string[];
  /** 自研：C27e 的只读标记 */
  readonly: boolean;
  /** 自研：沿用 C27d/C27e 的入参 schema 与返回说明 */
  input_schema: Record<string, unknown>;
  returns: string;
};

const SKILL_EXAMPLES: Record<string, string[]> = {
  ask: ["今晚想买条裙子，安静一点的店", "那家在几楼", "你们简介是什么"],
  search_merchants: ["按标签 / 类型 / 关键词搜本商场的店"],
  get_merchant: ["查某家店的名片和营业状态"],
  walking_minutes: ["两家店之间步行几分钟"],
  get_mall_info: ["商场营业时间与各楼层店数"],
  ask_shop_agent: ["问示例服装有没有小程序", "问那家的简介"],
  get_profile: ["店名、楼层、简介"],
  list_links: ["有没有小程序外链"],
};

/** 把 C27e 能力清单改成 A2A AgentSkill 形状（只加字段，不删旧字段） */
export function buildA2aSkills(
  businessType: BusinessType,
  isReadonly: (skillName: string) => boolean,
): A2ASkill[] {
  return listExternalSkillsForCard(businessType).map((skill) => {
    const readonly = isReadonly(skill.name);
    const examples = SKILL_EXAMPLES[skill.name];
    return {
      id: skill.name,
      name: skill.name,
      description: skill.description,
      tags: [businessType, readonly ? "readonly" : "stateful"],
      ...(examples ? { examples } : {}),
      readonly,
      input_schema: skill.input_schema,
      returns: skill.returns,
    };
  });
}

/** A2A 形状的商场 Card 增量字段（并进 buildAgentCard 的返回里） */
export function buildMallA2aFields(apiBaseUrl: string, agentId: string): Record<string, unknown> {
  return {
    /** 对齐 A2A AgentCard.supportedInterfaces（url / protocolBinding / protocolVersion） */
    supportedInterfaces: [
      {
        url: messageInterfaceBase(apiBaseUrl, agentId),
        protocolBinding: "HTTP+JSON",
        protocolVersion: A2A_PROTOCOL_VERSION,
      },
    ],
    /** 对齐 A2A AgentCard.securitySchemes：map → { httpAuthSecurityScheme: { scheme, description } } */
    securitySchemes: {
      bearer: {
        httpAuthSecurityScheme: {
          scheme: "Bearer",
          description:
            "向商场后台申请外部调用凭证（只读），请求头 Authorization: Bearer <token>；凭证需勾选 ask 能力。",
        },
      },
    },
    /** 对齐 A2A AgentCard.defaultInputModes / defaultOutputModes（媒体类型） */
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain", "application/json"],
    /** 自研：问答入口完整地址，省得客户端自己拼 */
    message_send_url: messageSendUrl(apiBaseUrl, agentId),
  };
}

/** 自研扩展声明：写在 capabilities.extensions（A2A 允许的扩展点） */
export function buildMallMessageExtension(apiBaseUrl: string, agentId: string): Record<string, unknown> {
  return {
    uri: MALL_MESSAGE_EXTENSION_URI,
    description:
      "商场只读文本问答入口：POST {url}/message:send 的子集。只收文本；无 Task / 流式 / 推送；不下单不付款。",
    required: false,
    params: {
      endpoint: messageSendUrl(apiBaseUrl, agentId),
      text_only: true,
      readonly: true,
      max_chars: MESSAGE_SEND_MAX_CHARS,
      default_rate_limit_per_minute: MESSAGE_SEND_DEFAULT_RATE_LIMIT,
      context_id: "可选。同一个 contextId 的多轮问答共享会话内记忆；不带则服务端生成并在响应里回传",
    },
  };
}

/** 薄店家 Card 上的 A2A 形状提问入口（与商场对称的小子集；勾选 ask） */
export function buildGenericA2aFields(apiBaseUrl: string, agentId: string): Record<string, unknown> {
  return {
    supportedInterfaces: [
      {
        url: messageInterfaceBase(apiBaseUrl, agentId),
        protocolBinding: "HTTP+JSON",
        protocolVersion: A2A_PROTOCOL_VERSION,
      },
    ],
    securitySchemes: {
      bearer: {
        httpAuthSecurityScheme: {
          scheme: "Bearer",
          description:
            "向商场后台申请外部调用凭证（只读），请求头 Authorization: Bearer <token>；凭证需勾选 ask 能力（与商场 ask 同一勾选）。",
        },
      },
    },
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain", "application/json"],
    message_send_url: messageSendUrl(apiBaseUrl, agentId),
  };
}

export function buildGenericMessageExtension(
  apiBaseUrl: string,
  agentId: string,
): Record<string, unknown> {
  return {
    uri: GENERIC_MESSAGE_EXTENSION_URI,
    description:
      "薄店家只读文本问答入口：POST {url}/message:send 的子集。答案只来自名片/外链；无 Task / 流式 / 推送；不下单不付款。",
    required: false,
    params: {
      endpoint: messageSendUrl(apiBaseUrl, agentId),
      text_only: true,
      readonly: true,
      max_chars: MESSAGE_SEND_MAX_CHARS,
      default_rate_limit_per_minute: MESSAGE_SEND_DEFAULT_RATE_LIMIT,
    },
  };
}

/** 入参 schema 的「骨架」：字段名 + 类型 + 必填 + 是否允许多余字段（不比 format / 长度 / 描述这些修饰） */
export function schemaShape(schema: unknown): unknown {
  if (!schema || typeof schema !== "object") {
    return null;
  }
  const s = schema as {
    type?: unknown;
    properties?: Record<string, { type?: unknown }>;
    required?: string[];
    additionalProperties?: unknown;
  };
  const props = Object.entries(s.properties ?? {})
    .map(([key, value]) => [key, value?.type ?? null] as const)
    .sort(([a], [b]) => a.localeCompare(b));
  return {
    type: s.type ?? null,
    props,
    required: [...(s.required ?? [])].sort(),
    additionalProperties: s.additionalProperties ?? null,
  };
}

/* ---------------- 与真实工具对比（C28b 验收 / C28f 攻击用例） ---------------- */

export type SkillDiff = { kind: string; detail: string };

/**
 * 对比 Card 上的 skills 与「真实工具」：
 * - 能力名必须等于注册表（SKILL_DEFINITIONS_BY_TYPE）与已注册 handler；
 * - 凡是模型可调的只读工具（registry.definitions()），入参 schema 必须和 Card 上写的一致；
 * - 商场 / generic 的 skills 必须全部 readonly。
 * 有任何不一致返回差异列表；一致返回 []。
 */
export function compareCardSkillsWithTools(input: {
  businessType: BusinessType;
  cardSkills: Array<{ id?: string; name: string; readonly?: boolean; input_schema?: unknown }>;
  registryTools: Array<{ name: string; inputSchema: Record<string, unknown> }>;
  hasHandler: (name: string) => boolean;
}): SkillDiff[] {
  const diffs: SkillDiff[] = [];
  const expected = SKILL_DEFINITIONS_BY_TYPE[input.businessType].map((s) => s.name);
  const cardNames = input.cardSkills.map((s) => s.name);

  for (const name of cardNames) {
    if (!expected.includes(name)) diffs.push({ kind: "card_has_unknown_skill", detail: name });
  }
  for (const name of expected) {
    if (!cardNames.includes(name)) diffs.push({ kind: "card_missing_skill", detail: name });
  }
  for (const skill of input.cardSkills) {
    if (skill.id !== undefined && skill.id !== skill.name) {
      diffs.push({ kind: "skill_id_mismatch", detail: skill.name });
    }
    if (!input.hasHandler(skill.name)) {
      diffs.push({ kind: "no_handler_for_skill", detail: skill.name });
    }
  }
  const toolNames = input.registryTools.map((t) => t.name);
  for (const tool of input.registryTools) {
    const onCard = input.cardSkills.find((s) => s.name === tool.name);
    if (!onCard) {
      diffs.push({ kind: "tool_not_on_card", detail: tool.name });
      continue;
    }
    if (JSON.stringify(schemaShape(onCard.input_schema)) !== JSON.stringify(schemaShape(tool.inputSchema))) {
      diffs.push({ kind: "schema_mismatch", detail: tool.name });
    }
  }
  if (input.businessType === "mall" || input.businessType === "generic") {
    for (const skill of input.cardSkills) {
      if (skill.readonly !== true) diffs.push({ kind: "not_readonly", detail: skill.name });
    }
  }
  // 卡上有、又不是 ask、也不在可调工具里 → 说明卡写了工具实际上没有
  if (input.businessType === "mall") {
    for (const name of cardNames) {
      if (name !== "ask" && !toolNames.includes(name)) {
        diffs.push({ kind: "card_skill_without_tool", detail: name });
      }
    }
  }
  return diffs;
}
