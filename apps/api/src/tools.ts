import {
  createToolRegistry,
  type ToolCallLogger,
  type ToolCallRecord,
  type ToolRegistry,
} from "@agent-code/agent-tools";
import { toolCalls, type Db } from "@agent-code/db";

import { getMenuItem, getRestaurantMenu } from "./menu";
import {
  listSoldOutTodayNames,
  precheckStock,
  stockBusinessDate,
} from "./menu-stock";
import {
  CANCEL_DRAFT_ORDER_DESCRIPTION,
  CANCEL_DRAFT_ORDER_SCHEMA,
  CREATE_DRAFT_ORDER_DESCRIPTION,
  CREATE_DRAFT_ORDER_SCHEMA,
  GET_DRAFT_ORDER_DESCRIPTION,
  GET_DRAFT_ORDER_SCHEMA,
  KITCHEN_STATUS_LABEL_ZH,
  UPDATE_DRAFT_ORDER_DESCRIPTION,
  UPDATE_DRAFT_ORDER_SCHEMA,
  cancelDraftOrder,
  createDraftOrder,
  getDraftOrderForTool,
  loadSubmittedOrders,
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
import { createStaffRequest } from "./staff";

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
        "查询本店当前在售的完整菜单，按分类分组。返回每道菜的 id、name、description、priceCents（价格，单位：分）、spicyLevel（0 不辣、1 微辣、2 中辣、3 特辣）、tags，以及可选项：variants（规格 [{id,name,priceCents,isDefault}]）、addons（加料 [{id,name,priceCents}]）、spiceChoices（这道菜可选的辣度，空数组=不能选辣度）。顾客要选规格/辣度/加料时，就用这里的 id 填给 create_draft_order / update_draft_order。今天卖完的菜不会出现在这里，另外在 sold_out_today 里给出它们的名字（只有名字）。不需要任何参数。",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: async (_args, context) => {
        // C24b：不在供应时间的分类整类不给模型，只附一句 not_serving_now（只有名字和时段）
        const menu = await getRestaurantMenu(db, context.restaurantId, {
          soldOut: "exclude",
          outOfHours: "exclude",
        });

        // 会话里的餐厅一定存在，理论上不会走到这里；真发生了让框架记成 error
        if (!menu) {
          throw new Error("menu missing");
        }

        // C23b：今天卖完的菜名单独附一份，让模型能回答「水煮鱼今天卖完了」
        const soldOutToday = await listSoldOutTodayNames(
          db,
          context.restaurantId,
          stockBusinessDate(),
        );

        const { notServingNow, ...rest } = menu;
        return {
          kind: "ok",
          data: {
            ...rest,
            sold_out_today: soldOutToday,
            ...(notServingNow && notServingNow.length > 0 ? { not_serving_now: notServingNow } : {}),
          },
        };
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
        // C12f：有 confirmed / submitted 也不拦推荐（只拦另开草稿）
        const recommendArgs = args as unknown as RecommendArgs;
        const rows = await loadPricedItems(
          db,
          context.restaurantId,
          recommendArgs.items.map((item) => item.item_id),
        );

        // C23b：今天卖完的菜不推荐、份数不够也不推荐（先于价格/忌口检查）
        const nameById = new Map(rows.map((row) => [row.id, row.name] as const));
        const stockCheck = await precheckStock(
          db,
          context.restaurantId,
          recommendArgs.items.map((item) => ({
            itemId: item.item_id,
            name: nameById.get(item.item_id.toLowerCase()) ?? "",
            quantity: item.quantity,
          })),
          stockBusinessDate(),
        );

        if (stockCheck.status === "sold_out") {
          return {
            kind: "rejected_rule",
            errorCode: "sold_out",
            details: { items: stockCheck.items, alternatives: stockCheck.alternatives },
          };
        }

        if (stockCheck.status === "not_enough_left") {
          return {
            kind: "rejected_rule",
            errorCode: "not_enough_left",
            details: {
              item_id: stockCheck.item_id,
              name: stockCheck.name,
              remaining: stockCheck.remaining,
            },
          };
        }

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
    {
      name: "call_staff",
      description:
        "替顾客呼叫服务员。与界面「呼叫服务员」按钮同一套逻辑：本会话已有未处理呼叫时不会重复新建。不要传 tableId / restaurantId（桌号只从会话解析）。可选 note（最多 50 字）。成功时告诉顾客已帮你叫服务员；already_open 时说已叫过、服务员正在来。",
      inputSchema: {
        type: "object",
        properties: {
          note: {
            type: "string",
            maxLength: 50,
            description: "可选备注，最多 50 字",
          },
        },
        additionalProperties: false,
      },
      execute: async (args, context) => {
        // tableId / restaurantId 因 additionalProperties:false 会被拒；即便绕过也只信 session
        const note = typeof args.note === "string" ? args.note : undefined;
        const result = await createStaffRequest(db, context.sessionId, { note });

        if (result.status === "session_not_found" || result.status === "code_disabled") {
          return { kind: "not_found", errorCode: "session_not_found" };
        }

        return {
          kind: "ok",
          data: {
            already_open: result.request.already_open,
            message: result.request.message,
            status: result.request.status,
          },
        };
      },
    },
    {
      name: "get_order_status",
      description:
        "查询本会话已提交给厨房的订单进度（只读）。返回每张单的订单号末 6 位、status、progress_label（已提交/制作中/可取餐/已完成）、progress_text（按道显示的进度，如「5 道菜已上 3 道」/「菜已上齐」），以及每道菜的 name、quantity、kitchen_label（待做/在做/已出餐）。不需要任何参数。不要传 sessionId / tableId。没有已交厨房的单时 orders 为空数组。",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: async (_args, context) => {
        const submitted = await loadSubmittedOrders(db, context.sessionId);
        return {
          kind: "ok",
          data: {
            orders: submitted.map((order) => ({
              order_id_tail: order.id.slice(-6),
              status: order.status,
              progress_label:
                order.progress_label ?? KITCHEN_STATUS_LABEL_ZH[order.status] ?? order.status,
              progress_text: order.progress_text,
              items: order.items.map((item) => ({
                name: item.name,
                quantity: item.quantity,
                kitchen_label: item.kitchen_label ?? "待做",
              })),
            })),
          },
        };
      },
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
