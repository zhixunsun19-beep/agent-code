/**
 * 外部 ask：门店 Agent 用模型回答，模型只能看到只读工具。
 * 不建顾客会话、不写 messages / sessions。
 */

import {
  createFakeChatModel,
  type ChatModel,
  type ToolCall,
  type ToolResult,
  type ToolRound,
} from "@agent-code/agent-core";
import {
  createToolRegistry,
  type ToolCallLogger,
  type ToolRegistry,
} from "@agent-code/agent-tools";
import type { Db } from "@agent-code/db";

import { getMenuItem, getRestaurantMenu } from "./menu";
import { listSoldOutTodayNames, stockBusinessDate } from "./menu-stock";
import {
  RECOMMEND_ITEMS_DESCRIPTION,
  RECOMMEND_ITEMS_SCHEMA,
  evaluateRecommendation,
  loadPricedItems,
  type RecommendArgs,
} from "./recommend";

const MAX_TOOL_ROUNDS = 3;
const MAX_TOOL_CALLS_PER_ROUND = 5;

const ASK_SYSTEM = `你是餐厅门店助手。只能用只读工具（查菜单、查菜品、推荐）回答顾客问题。
不要下单、不要改单、不要呼叫服务员、不要订位。回答用简洁中文。`;

export function createReadonlyToolRegistry(db: Db): ToolRegistry {
  return createToolRegistry([
    {
      name: "get_menu",
      description: "查询本店当前在售完整菜单。",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: async (_args, context) => {
        // C24b：不在供应时间的分类不给模型，只附名字
        const fullMenu = await getRestaurantMenu(db, context.restaurantId, {
          soldOut: "exclude",
          outOfHours: "exclude",
        });
        if (!fullMenu) {
          throw new Error("menu missing");
        }
        const { notServingNow, ...menu } = fullMenu;
        // C23b：今天卖完的菜名单独附一份（只给名字）
        const soldOutToday = await listSoldOutTodayNames(
          db,
          context.restaurantId,
          stockBusinessDate(),
        );
        return {
          kind: "ok",
          data: {
            ...menu,
            sold_out_today: soldOutToday,
            ...(notServingNow && notServingNow.length > 0 ? { not_serving_now: notServingNow } : {}),
          },
        };
      },
    },
    {
      name: "get_menu_item",
      description: "按菜品 id 查询在售菜详情。",
      inputSchema: {
        type: "object",
        properties: {
          item_id: { type: "string", minLength: 1, maxLength: 64 },
        },
        required: ["item_id"],
        additionalProperties: false,
      },
      execute: async (args, context) => {
        const item = await getMenuItem(db, context.restaurantId, args.item_id as string);
        if (!item) {
          return { kind: "not_found", errorCode: "item_not_found" };
        }
        return { kind: "ok", data: item };
      },
    },
    {
      name: "recommend_items",
      description: RECOMMEND_ITEMS_DESCRIPTION,
      inputSchema: RECOMMEND_ITEMS_SCHEMA,
      execute: async (args, context) => {
        const recommendArgs = args as unknown as RecommendArgs;
        const rows = await loadPricedItems(
          db,
          context.restaurantId,
          recommendArgs.items.map((item) => item.item_id),
        );
        return evaluateRecommendation(recommendArgs, rows);
      },
    },
  ]);
}

export type AskRejectedTool = {
  name: string;
  status: string;
  errorCode: string | null;
};

export type AskResult = {
  answer: string;
  item_ids: string[];
  rejected_tools: AskRejectedTool[];
};

function collectItemIds(payload: unknown, into: Set<string>): void {
  if (!payload || typeof payload !== "object") {
    return;
  }
  if (Array.isArray(payload)) {
    for (const item of payload) {
      collectItemIds(item, into);
    }
    return;
  }
  const record = payload as Record<string, unknown>;
  for (const [key, value] of Object.entries(record)) {
    if ((key === "id" || key === "item_id") && typeof value === "string") {
      into.add(value);
    } else {
      collectItemIds(value, into);
    }
  }
}

export async function runExternalAsk(options: {
  db: Db;
  chatModel: ChatModel;
  restaurantId: string;
  question: string;
}): Promise<AskResult> {
  const { db, chatModel, restaurantId, question } = options;
  const registry = createReadonlyToolRegistry(db);
  const rejectedTools: AskRejectedTool[] = [];
  const itemIds = new Set<string>();

  const log: ToolCallLogger = async (record) => {
    if (
      record.status === "rejected_not_allowed" ||
      record.status === "rejected_bad_args" ||
      record.status === "rejected_limit"
    ) {
      rejectedTools.push({
        name: record.toolName,
        status: record.status,
        errorCode: record.errorCode,
      });
    }
    if (record.status === "ok") {
      collectItemIds(record.output, itemIds);
    }
  };

  const toolRounds: ToolRound[] = [];
  let answer = "";

  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    const result = await chatModel.chat({
      system: ASK_SYSTEM,
      history: [],
      message: question,
      tools: registry.definitions(),
      toolRounds,
    });

    const calls: ToolCall[] = result.toolCalls ?? [];
    if (calls.length === 0) {
      answer = result.content.trim() || "暂时没有合适的回答。";
      break;
    }

    const results: ToolResult[] = [];
    for (let index = 0; index < calls.length; index += 1) {
      const call = calls[index];
      if (!call) {
        continue;
      }
      const run =
        index < MAX_TOOL_CALLS_PER_ROUND
          ? await registry.run(
              call,
              { sessionId: "external-ask", restaurantId, tableId: null },
              log,
            )
          : await registry.reject(
              call,
              { sessionId: "external-ask", restaurantId, tableId: null },
              log,
              "too_many_tool_calls",
            );
      results.push({ toolCallId: call.id, content: run.content });
    }

    toolRounds.push({
      assistantContent: result.content,
      toolCalls: calls,
      results,
    });
  }

  if (!answer) {
    answer = "我查过菜单了，请换个问法再试一次。";
  }

  return {
    answer,
    item_ids: [...itemIds],
    rejected_tools: rejectedTools,
  };
}

/** 测试辅助：确认假模型默认可用 */
export function defaultAskModel(): ChatModel {
  return createFakeChatModel();
}
