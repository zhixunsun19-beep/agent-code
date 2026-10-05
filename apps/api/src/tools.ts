import {
  createToolRegistry,
  type ToolCallLogger,
  type ToolCallRecord,
  type ToolRegistry,
} from "@agent-code/agent-tools";
import { orders, toolCalls, type Db } from "@agent-code/db";
import { and, eq, inArray } from "drizzle-orm";

import { getMenuItem, getRestaurantMenu } from "./menu";
import {
  CANCEL_DRAFT_ORDER_DESCRIPTION,
  CANCEL_DRAFT_ORDER_SCHEMA,
  CREATE_DRAFT_ORDER_DESCRIPTION,
  CREATE_DRAFT_ORDER_SCHEMA,
  GET_DRAFT_ORDER_DESCRIPTION,
  GET_DRAFT_ORDER_SCHEMA,
  UPDATE_DRAFT_ORDER_DESCRIPTION,
  UPDATE_DRAFT_ORDER_SCHEMA,
  cancelDraftOrder,
  createDraftOrder,
  getDraftOrderForTool,
  promoteExpiredConfirmed,
  updateDraftOrder,
  type DraftOrderArgs,
  type UpdateDraftOrderArgs,
} from "./order";
import {
  RECOMMEND_ITEMS_DESCRIPTION,
  RECOMMEND_ITEMS_SCHEMA,
  evaluateRecommendation,
  loadPricedItems,
  type RecommendArgs,
} from "./recommend";

/**
 * 本店的菜单、推荐和草稿订单工具。
 *
 * 餐厅**只从 context.restaurantId 拿**（服务端按会话查出来的），这些工具的参数里
 * 都没有餐厅 —— 模型多传一个 restaurant_id 会被参数校验直接拒掉。
 *
 * 菜单和价格查询直接复用 menu.ts / recommend.ts 里的函数，menu.ts 一个字都不用改。
 */
export function createMenuToolRegistry(db: Db): ToolRegistry {
  return createToolRegistry([
    {
      name: "get_menu",
      description:
        "查询本店当前在售的完整菜单，按分类分组。返回每道菜的 id、name、description、priceCents（价格，单位：分）、spicyLevel（0 不辣、1 微辣、2 中辣、3 特辣）、tags。不需要任何参数。",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: async (_args, context) => {
        const menu = await getRestaurantMenu(db, context.restaurantId);

        // 会话里的餐厅一定存在，理论上不会走到这里；真发生了让框架记成 error
        if (!menu) {
          throw new Error("menu missing");
        }

        return { kind: "ok", data: menu };
      },
    },
    {
      name: "get_menu_item",
      description:
        "按菜品 id 查询本店一道在售菜的详情。item_id 必须是 get_menu 结果里的菜品 id。查不到（不存在或已下架）会返回 item_not_found。",
      inputSchema: {
        type: "object",
        properties: {
          item_id: {
            type: "string",
            minLength: 1,
            maxLength: 64,
            description: "菜品 id（来自 get_menu 的结果）",
          },
        },
        required: ["item_id"],
        additionalProperties: false,
      },
      execute: async (args, context) => {
        // 已经过 Ajv 校验，这里一定是非空字符串
        const itemId = args.item_id as string;
        const item = await getMenuItem(db, context.restaurantId, itemId);

        // 不存在 / 已下架 / 别家店的 / 不是 uuid 的，一律这么说，不给更多信息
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
        // 已经过 Ajv 校验，形状和 RecommendArgs 一致
        await promoteExpiredConfirmed(db, { sessionId: context.sessionId });

        const [confirmed] = await db
          .select({ id: orders.id })
          .from(orders)
          .where(
            and(
              eq(orders.sessionId, context.sessionId),
              inArray(orders.status, ["confirmed", "submitted"]),
            ),
          )
          .limit(1);

        if (confirmed) {
          return { kind: "rejected_rule", errorCode: "order_already_confirmed" };
        }

        const recommendArgs = args as unknown as RecommendArgs;
        const rows = await loadPricedItems(
          db,
          context.restaurantId,
          recommendArgs.items.map((item) => item.item_id),
        );

        // 查价在本店范围内完成，核算全是整数分，模型碰不到价格
        return evaluateRecommendation(recommendArgs, rows);
      },
    },
    {
      name: "create_draft_order",
      description: CREATE_DRAFT_ORDER_DESCRIPTION,
      inputSchema: CREATE_DRAFT_ORDER_SCHEMA,
      execute: async (args, context) => {
        const draftArgs = args as unknown as DraftOrderArgs;
        return createDraftOrder(db, context, draftArgs);
      },
    },
    {
      name: "get_draft_order",
      description: GET_DRAFT_ORDER_DESCRIPTION,
      inputSchema: GET_DRAFT_ORDER_SCHEMA,
      execute: async (_args, context) => getDraftOrderForTool(db, context),
    },
    {
      name: "update_draft_order",
      description: UPDATE_DRAFT_ORDER_DESCRIPTION,
      inputSchema: UPDATE_DRAFT_ORDER_SCHEMA,
      execute: async (args, context) => {
        const updateArgs = args as unknown as UpdateDraftOrderArgs;
        return updateDraftOrder(db, context, updateArgs);
      },
    },
    {
      name: "cancel_draft_order",
      description: CANCEL_DRAFT_ORDER_DESCRIPTION,
      inputSchema: CANCEL_DRAFT_ORDER_SCHEMA,
      execute: async (_args, context) => cancelDraftOrder(db, context),
    },
  ]);
}

/** 往 tool_calls 表插一行。写失败就让错误往外抛，避免出现「执行了但没记」 */
export function createToolCallLogger(db: Db): ToolCallLogger {
  return async (record: ToolCallRecord) => {
    await db.insert(toolCalls).values({
      sessionId: record.sessionId,
      toolName: record.toolName,
      arguments: record.arguments,
      status: record.status,
      errorCode: record.errorCode,
      durationMs: record.durationMs,
      output: record.output,
    });
  };
}
