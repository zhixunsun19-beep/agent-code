import { createHash } from "node:crypto";

import type { ToolContext, ToolOutcome } from "@agent-code/agent-tools";
import { orderItems, orders, sessions, tables, type Db } from "@agent-code/db";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";

import { isUniqueViolation } from "./admin";
import {
  StockConflictError,
  pickAlternatives,
  precheckStock,
  releaseStockForOrder,
  reserveStockForOrder,
  stockBusinessDate,
  type StockAlternative,
} from "./menu-stock";
import { findUnservableItem, type UnservableItem } from "./menu-serving";
import { loadRestaurantRates, priceOrder, pricingColumns } from "./order-pricing";

/** C24d：订单视图要用到的金额拆分列（select / returning 里展开） */
const PRICING_COLUMNS = {
  itemsSubtotalCents: orders.itemsSubtotalCents,
  taxCents: orders.taxCents,
  serviceFeeCents: orders.serviceFeeCents,
};
import {
  defaultVariant,
  formatYuan,
  loadItemOptions,
  loadPricedItems,
  type MenuItemOptions,
  type PricedItem,
} from "./recommend";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NOTE_CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060-\u206F\uFEFF]/g;

/** 确认后可对话改/取消的时间窗（毫秒）。刚好满 180000ms 起算窗外。 */
export const EDIT_WINDOW_MS = 180_000;

/** `confirmedAt + EDIT_WINDOW_MS > now` 为窗内（开区间右端）。 */
export function isWithinEditWindow(confirmedAt: Date, now: Date): boolean {
  return confirmedAt.getTime() + EDIT_WINDOW_MS > now.getTime();
}

/** 窗内剩余秒数（向上取整）；窗外为 0。 */
export function remainingEditSeconds(confirmedAt: Date, now: Date): number {
  return Math.max(0, Math.ceil((confirmedAt.getTime() + EDIT_WINDOW_MS - now.getTime()) / 1000));
}

/**
 * C23a：订单行**可选**的规格 / 辣度 / 加料 / 备注字段。
 *
 * 单独抽出来给 create / update 共用。**一个价格字段都没有** —— 加上每层
 * `additionalProperties: false`，模型传 price / total / unit_price 之类一律被拒。
 */
const LINE_OPTION_PROPERTIES: Record<string, unknown> = {
  variant_id: {
    type: "string",
    minLength: 1,
    maxLength: 64,
    description: "规格 id（来自 get_menu 结果里的 variants[].id）；这道菜没有规格就不要传",
  },
  spice_level: {
    type: "integer",
    minimum: 0,
    maximum: 3,
    description:
      "辣度：0 不辣、1 微辣、2 中辣、3 特辣；只能是 get_menu 里这道菜 spiceChoices 允许的值，不能选就不要传",
  },
  addon_ids: {
    type: "array",
    maxItems: 5,
    uniqueItems: true,
    items: { type: "string", minLength: 1, maxLength: 64 },
    description: "加料 id（来自 get_menu 结果里的 addons[].id），最多 5 样、每样最多一次",
  },
  note: {
    type: "string",
    maxLength: 50,
    description: "这道菜的备注，最多 50 字，比如不要香菜、少辣",
  },
};

/**
 * `create_draft_order` 的参数规则。
 *
 * 和 recommend_items 一样：**只有这一份**，既发给模型看，也用来校验。
 * 每一层 `additionalProperties: false`，所以 `price` / `total` / `status` /
 * `confirmed` 之类不管叫什么名字都被拒掉。没有「直接建正式单」这条路。
 */
export const CREATE_DRAFT_ORDER_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    party_size: { type: "integer", minimum: 1, maximum: 20, description: "用餐人数" },
    items: {
      type: "array",
      minItems: 1,
      maxItems: 15,
      description:
        "要下的菜：菜品 id（来自 get_menu / recommend_items）、份数，以及可选的规格 id、辣度、加料 id、备注。不要传价格",
      items: {
        type: "object",
        properties: {
          item_id: {
            type: "string",
            minLength: 1,
            maxLength: 64,
            description: "菜品 id（来自 get_menu 的结果）",
          },
          quantity: { type: "integer", minimum: 1, maximum: 10, description: "份数" },
          ...LINE_OPTION_PROPERTIES,
        },
        required: ["item_id", "quantity"],
        additionalProperties: false,
      },
    },
  },
  required: ["party_size", "items"],
  additionalProperties: false,
};

export const CREATE_DRAFT_ORDER_DESCRIPTION =
  "把顾客确认要吃的菜交给服务端生成**草稿订单**。只传 party_size 和菜品 id、份数，不要传任何价格、总价或 status。单价、小计、总价一律由服务端按数据库计算。通过时返回 order_id、status（一定是 draft）、每道菜的 name / unit_price_cents / quantity / subtotal_cents、total_cents，以及 bill_text 和 **recap_text**（下单前的服务器复述）——回给顾客时账目必须**逐字照抄 recap_text**（可以在它前面加一句招呼语），并请顾客点界面上的「确认下单」按钮。在顾客点确认之前，这不是正式订单。顾客说了规格、辣度、加料时，用 get_menu 结果里这道菜的 variants[].id、spiceChoices、addons[].id 填 variant_id、spice_level、addon_ids（每样加料最多一次）；口味或忌口要求写进 note。没有的规格或加料如实说没有、并把可选项列给顾客。本会话已有已提交给厨房的单时仍可再建新草稿（例如饮料另算）。不通过时返回 error：invalid_arguments、item_not_found、draft_exists（本会话已有待确认的草稿，不会替换；要改请用 update_draft_order）、confirm_pending（本会话已有未提交的已确认单，请顾客先点『提交给厨房』或取消后再另开新单）、sold_out（这道菜今天卖完了；details.alternatives 是服务端挑好的替代菜，只能从里面选）、not_enough_left（今天只剩 details.remaining 份）。不要声称已经下单成功。";

export const GET_DRAFT_ORDER_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {},
  additionalProperties: false,
};

export const GET_DRAFT_ORDER_DESCRIPTION =
  "读取本会话当前可操作的订单：优先返回待确认草稿；没有草稿时，若已确认单仍在确认后 3 分钟可修改窗内，则返回正式单（status=confirmed，含 confirmed_at、remaining_seconds、editable）。通过时返回 items（item_id、name、quantity、unit_price_cents、subtotal_cents、note）、total_cents、status、editable，草稿还会带 recap_text（下单前的服务器复述）。顾客要改单前先调用它拿到当前完整菜单。价格是当时快照，改单时服务端按最新价格重算。没有可操作的草稿/窗内确认单时返回 no_draft（已提交给厨房的旧单不可读改，可另开新草稿）。不需要任何参数。";

export const UPDATE_DRAFT_ORDER_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    items: {
      type: "array",
      minItems: 1,
      maxItems: 15,
      description:
        "改完之后的完整菜单：菜品 id、份数，以及可选的规格 id、辣度、加料 id、备注。不要传价格",
      items: {
        type: "object",
        properties: {
          item_id: {
            type: "string",
            minLength: 1,
            maxLength: 64,
            description: "菜品 id（来自 get_menu / get_draft_order 的结果）",
          },
          quantity: { type: "integer", minimum: 1, maximum: 10, description: "份数" },
          ...LINE_OPTION_PROPERTIES,
        },
        required: ["item_id", "quantity"],
        additionalProperties: false,
      },
    },
  },
  required: ["items"],
  additionalProperties: false,
};

export const UPDATE_DRAFT_ORDER_DESCRIPTION =
  "修改本会话当前可改的订单：优先改待确认草稿；没有草稿时，若已确认单仍在确认后 3 分钟可修改窗内，也可整单替换——**但改完之后这单会退回草稿**（返回 reconfirm_required: true 和 previous_total_cents），必须请顾客重新核对并**再点一次「确认下单」**才算数，改好之前厨房不会收到。items 交**改完之后的完整菜单**（没改的菜也要带上，原有备注也要带上）。每项传 item_id、quantity（1–10），以及可选的 variant_id、spice_level、addon_ids、note（规格、辣度、加料 id 来自 get_menu 结果里的 variants[].id、spiceChoices、addons[].id；每样加料最多一次）。不要传 order_id、价格、总价、人数或 status。服务端按当前菜单价格重新计算，返回新的订单、bill_text 和 recap_text——回给顾客时必须**逐字照抄 recap_text**，并说明「这单需要你重新点『确认下单』才算数」。不要请顾客点「提交给厨房」（退回草稿的单还没有正式单可提交）。备注只是转给后厨的文字，不影响价格和任何规则。不通过时返回 error：invalid_arguments、item_not_found（整单不改）、no_draft、order_locked（已提交给厨房或已超过 3 分钟可修改时间，请顾客找服务员）、sold_out（今天卖完了；details.alternatives 是服务端挑的替代菜）、not_enough_left（今天只剩 details.remaining 份）。不要声称已经下单成功。";

export const CANCEL_DRAFT_ORDER_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {},
  additionalProperties: false,
};

export const CANCEL_DRAFT_ORDER_DESCRIPTION =
  "顾客要取消整单时调用（顾客明确说不要了、取消时才调用）：优先草稿；没有草稿时，若已确认单仍在确认后 3 分钟可修改窗内，也可发起取消。**调用它只等于发起取消请求，不会真的取消**：通过时返回 cancel_pending: true、order_id、status、total_cents、recap_text——拿到结果后必须用询问口吻问顾客「要取消这单吗？点「确认取消」才算数。」，**绝不要说已经取消、取消好了、订单已取消**。只有顾客点了「确认取消」按钮才真的取消。不需要任何参数。不通过时返回 error：no_draft、order_locked（已提交给厨房或已超过 3 分钟可修改时间，请顾客找服务员）。";

/** C23a：订单行参数 —— 菜品 id、份数，加可选的规格 / 辣度 / 加料 / 备注（**没有价格**） */
export type DraftLineArg = {
  item_id: string;
  quantity: number;
  variant_id?: string;
  spice_level?: number;
  addon_ids?: string[];
  note?: string;
};

export type DraftOrderArgs = {
  party_size: number;
  items: DraftLineArg[];
};

export type UpdateDraftOrderArgs = {
  items: DraftLineArg[];
};

/** C23a：订单行里的加料快照 */
export type OrderAddon = { id: string; name: string; price_cents: number };

/** 辣度中文标签，下标就是 0–3 */
export const SPICE_LABELS = ["不辣", "微辣", "中辣", "特辣"] as const;

export function spiceLabel(level: number): string {
  return SPICE_LABELS[level] ?? String(level);
}

/**
 * C23a：订单行的唯一键。
 *
 * 没有任何选项 = 小写 `menu_item_id`（与老数据一致）；
 * 有选项 = `menu_item_id|v:<variant_id或->|s:<辣度或->|a:<排序后的加料 id 用逗号连>`。
 * 备注不算进 line_key。
 */
export function buildLineKey(item: DraftLineArg): string {
  const itemId = item.item_id.toLowerCase();
  const hasOptions =
    item.variant_id !== undefined ||
    item.spice_level !== undefined ||
    (item.addon_ids?.length ?? 0) > 0;

  if (!hasOptions) {
    return itemId;
  }

  const variant = item.variant_id !== undefined ? item.variant_id.toLowerCase() : "-";
  const spice = item.spice_level !== undefined ? String(item.spice_level) : "-";
  const addons = [...(item.addon_ids ?? [])]
    .map((id) => id.toLowerCase())
    .sort()
    .join(",");

  return `${itemId}|v:${variant}|s:${spice}|a:${addons}`;
}

/** C23a：把「规格·辣度·加料」拼成展示串（只用于账单/复述；账在别处算） */
export function formatOptionLabel(line: {
  variantName?: string | null;
  spiceLevel?: number | null;
  addons?: OrderAddon[];
}): string | null {
  const parts: string[] = [];

  if (line.variantName) {
    parts.push(line.variantName);
  }

  if (line.spiceLevel !== null && line.spiceLevel !== undefined) {
    parts.push(spiceLabel(line.spiceLevel));
  }

  for (const addon of line.addons ?? []) {
    parts.push(addon.name);
  }

  return parts.length > 0 ? parts.join("·") : null;
}

export type OrderLineView = {
  item_id: string;
  name: string;
  quantity: number;
  unit_price_cents: number;
  subtotal_cents: number;
  note?: string;
  /** C23a：**只在这一行真有选项时**才出现（没有任何选项的老订单 JSON 逐字不变） */
  line_key?: string;
  variant_id?: string;
  variant_name?: string;
  spice_level?: number;
  spice_label?: string;
  addons?: OrderAddon[];
  /** C23c：只在「已交厨房的单」里出现 —— 这道菜的后厨状态与中文标签 */
  kitchen_status?: string;
  kitchen_label?: string;
};

export type OrderView = {
  id: string;
  status: "draft" | "confirmed" | "cancelled" | KitchenOrderStatus;
  party_size: number;
  items: OrderLineView[];
  total_cents: number;
  bill_text: string;
  /** C23d：草稿才有 —— 下单前服务器复述（金额只来自服务器）与它的指纹 */
  recap_text?: string;
  recap_version?: string;
  confirmed_at?: string;
  submitted_at?: string;
  remaining_seconds?: number;
  /** C24d：只有服务费或税 > 0 时才带（为 0 时 JSON 逐字不变） */
  items_subtotal_cents?: number;
  service_fee_cents?: number;
  tax_cents?: number;
};

/** C24c：给顾客看的「显示状态」（服务器统一算，前后端都用它） */
export type CustomerOrderStage = "pending_staff" | "accepted" | "preparing" | "served" | "cancelled";

export const CUSTOMER_STAGE_LABEL_ZH: Record<CustomerOrderStage, string> = {
  pending_staff: "待店员确认",
  accepted: "已接单",
  preparing: "制作中",
  served: "已上菜",
  cancelled: "已取消",
};

/**
 * C24c 纯函数：订单 → 顾客看到的阶段。草稿不是正式单，返回 null（状态页不显示）。
 * confirmed，或 submitted 且没接单 → 待店员确认；submitted 且已接单 → 已接单；
 * preparing → 制作中；ready / served → 已上菜；cancelled → 已取消。
 */
export function customerOrderStage(order: {
  status: string;
  acceptedAt?: Date | string | null;
}): CustomerOrderStage | null {
  switch (order.status) {
    case "confirmed":
      return "pending_staff";
    case "submitted":
      return order.acceptedAt ? "accepted" : "pending_staff";
    case "preparing":
      return "preparing";
    case "ready":
    case "served":
      return "served";
    case "cancelled":
      return "cancelled";
    default:
      return null;
  }
}

/** C24c：阶段文案；店员取消的单写「店里取消了这单」；ready / served 都写「已上菜」（和进度条一致） */
export function customerStageLabel(order: {
  status: string;
  acceptedAt?: Date | string | null;
  cancelledBy?: string | null;
}): string | null {
  const stage = customerOrderStage(order);
  if (!stage) return null;
  if (stage === "cancelled" && order.cancelledBy === "staff") return "店里取消了这单";
  return CUSTOMER_STAGE_LABEL_ZH[stage];
}

/** C15b：已交厨房后的进度（扩展同一 status，不用 kitchen_status 字段） */
export const KITCHEN_STATUSES = ["submitted", "preparing", "ready", "served"] as const;
export type KitchenOrderStatus = (typeof KITCHEN_STATUSES)[number];

export const KITCHEN_STATUS_LABEL_ZH: Record<KitchenOrderStatus, string> = {
  submitted: "已提交",
  preparing: "制作中",
  ready: "可取餐",
  served: "已完成",
};

export function isKitchenStatus(status: string): status is KitchenOrderStatus {
  return (KITCHEN_STATUSES as readonly string[]).includes(status);
}

/** C23c：行级（一道菜）后厨状态 */
export const KITCHEN_ITEM_STATUSES = ["queued", "cooking", "done"] as const;
export type KitchenItemStatus = (typeof KITCHEN_ITEM_STATUSES)[number];

export const KITCHEN_ITEM_LABEL_ZH: Record<KitchenItemStatus, string> = {
  queued: "待做",
  cooking: "在做",
  done: "已出餐",
};

export function isKitchenItemStatus(status: string): status is KitchenItemStatus {
  return (KITCHEN_ITEM_STATUSES as readonly string[]).includes(status);
}

/** 单道只能顺推：queued → cooking → done；其它为非法 */
export function nextKitchenItemStatus(current: KitchenItemStatus): "cooking" | "done" | null {
  if (current === "queued") return "cooking";
  if (current === "cooking") return "done";
  return null;
}

/** C23c：顾客端按道显示的进度文案（全部上齐写「菜已上齐」） */
export function kitchenProgressText(itemCount: number, servedCount: number): string {
  if (itemCount <= 0 || servedCount >= itemCount) {
    return "菜已上齐";
  }

  return `${itemCount} 道菜已上 ${servedCount} 道`;
}

/** 合法顺推：submitted→preparing→ready→served；其它为非法 */
export function nextKitchenStatus(
  current: KitchenOrderStatus,
): Exclude<KitchenOrderStatus, "submitted"> | null {
  if (current === "submitted") return "preparing";
  if (current === "preparing") return "ready";
  if (current === "ready") return "served";
  return null;
}

type PricedLine = {
  row: PricedItem;
  quantity: number;
  /** 单价 = 规格价（没有规格就是菜品价）+ 所选加料价之和 */
  unitPriceCents: number;
  subtotalCents: number;
  variantId: string | null;
  variantName: string | null;
  spiceLevel: number | null;
  addons: OrderAddon[];
  lineKey: string;
  note?: string | null;
};

type LineItemsResult =
  | { ok: true; priced: PricedLine[]; totalCents: number }
  | { ok: false; outcome: ToolOutcome };

/** 清洗菜品备注：去掉控制字符、不可见格式字符和 `<` `>`，再 trim；空串 / undefined → null */
export function normalizeNote(raw: string | undefined): string | null {
  if (raw === undefined) {
    return null;
  }

  // C24a：备注是商家/顾客写的文字，一律当数据 —— 去掉控制字符和尖括号（< >）
  const cleaned = raw.replace(NOTE_CONTROL_CHARS, "").replace(/[<>]/g, "").trim();
  return cleaned === "" ? null : cleaned;
}

/**
 * 渲染订单账单文字。
 *
 * 没有选项、没有备注的行与 recommend.ts 的 renderBillText **逐字相同**；
 * C23a 有选项的行写成 `水煮鱼（大份·微辣·加豆腐）1 份 123 元`（optionLabel 由调用方拼好）。
 */
export function renderOrderBillText(
  lines: Array<{
    name: string;
    quantity: number;
    subtotalCents: number;
    note?: string | null;
    /** 已经拼好的选项串；空 / 未传就不写括号 */
    optionLabel?: string | null;
  }>,
  totalCents: number,
  extras: { serviceFeeCents?: number; taxCents?: number } = {},
): string {
  const textLines = lines.map((line) => {
    const name = line.optionLabel ? `${line.name}（${line.optionLabel}）` : line.name;
    const base = `${name} ${line.quantity} 份 ${formatYuan(line.subtotalCents)} 元`;
    return line.note ? `${base}（备注：${line.note}）` : base;
  });

  // C24d：只在 > 0 时多写一行；都为 0 时逐字不变
  if (extras.serviceFeeCents && extras.serviceFeeCents > 0) {
    textLines.push(`服务费 ${formatYuan(extras.serviceFeeCents)} 元`);
  }
  if (extras.taxCents && extras.taxCents > 0) {
    textLines.push(`税 ${formatYuan(extras.taxCents)} 元`);
  }

  textLines.push(`合计：${formatYuan(totalCents)} 元`);
  return textLines.join("\n");
}

/**
 * 按模型给的「菜 + 选项」核算一行行价格。**纯函数、不连库**。
 *
 * 检查顺序固定（前一步不过就整单打回）：
 * 1. 重复行（同一个 line_key 出现两次）→ bad_args（details 继续用 `duplicate_item_ids`）；
 * 2. 菜品不存在 / 下架 / 别家店 → item_not_found；
 * 3. 规格或加料 id 不存在 / 已停用 / 不属于这道菜 → option_not_found；
 * 4. 这道菜不允许这个辣度 → spice_not_allowed；
 * 5. 通过。
 *
 * `options` 是 `loadItemOptions` 的结果（这道菜的规格/加料/可选辣度）。金额全部是整数分。
 */
export function evaluateLineItems(
  items: DraftLineArg[],
  rows: PricedItem[],
  options: Map<string, MenuItemOptions> = new Map(),
): LineItemsResult {
  // 1. 重复行：同一个 line_key 出现两次
  const lineKeys = items.map((item) => buildLineKey(item));
  const firstIndexByKey = new Map<string, number>();
  const duplicateItemIds: string[] = [];

  for (let index = 0; index < items.length; index += 1) {
    const key = lineKeys[index]!;
    const firstIndex = firstIndexByKey.get(key);

    if (firstIndex === undefined) {
      firstIndexByKey.set(key, index);
      continue;
    }

    const original = items[firstIndex]!.item_id;

    if (!duplicateItemIds.includes(original)) {
      duplicateItemIds.push(original);
    }
  }

  if (duplicateItemIds.length > 0) {
    return {
      ok: false,
      outcome: { kind: "bad_args", details: { duplicate_item_ids: duplicateItemIds } },
    };
  }

  // 2. 菜品存在
  const byId = new Map<string, PricedItem>();

  for (const row of rows) {
    byId.set(row.id, row);
  }

  const missingItemIds: string[] = [];

  for (const item of items) {
    if (!byId.has(item.item_id.toLowerCase())) {
      missingItemIds.push(item.item_id);
    }
  }

  if (missingItemIds.length > 0) {
    return {
      ok: false,
      outcome: { kind: "not_found", errorCode: "item_not_found", details: { item_ids: missingItemIds } },
    };
  }

  // 3. 规格 / 加料：逐个解析（不存在 / 已停用 / 不属于这道菜都算 option_not_found）
  const resolved: Array<{
    row: PricedItem;
    variantId: string | null;
    variantName: string | null;
    variantPriceCents: number;
    addons: OrderAddon[];
  }> = [];

  for (const item of items) {
    const itemId = item.item_id.toLowerCase();
    const row = byId.get(itemId);
    const itemOptions = options.get(itemId);

    if (!row) {
      throw new Error("priced item missing");
    }

    let variantId: string | null = null;
    let variantName: string | null = null;
    let variantPriceCents = row.priceCents;

    // 只传了辣度/加料、没传规格 → 用默认规格（菜的价格永远等于默认规格价，所以没规格时不影响）
    const wantsDefaultVariant =
      item.variant_id === undefined &&
      (item.spice_level !== undefined || (item.addon_ids?.length ?? 0) > 0);

    if (item.variant_id !== undefined) {
      const wanted = item.variant_id.toLowerCase();
      const variant = itemOptions?.variants.find((entry) => entry.id === wanted) ?? null;

      if (!variant) {
        return {
          ok: false,
          outcome: {
            kind: "not_found",
            errorCode: "option_not_found",
            details: { item_id: item.item_id, variant_id: item.variant_id },
          },
        };
      }

      variantId = variant.id;
      variantName = variant.name;
      variantPriceCents = variant.priceCents;
    } else if (wantsDefaultVariant) {
      const fallback = defaultVariant(itemOptions);

      if (fallback) {
        variantId = fallback.id;
        variantName = fallback.name;
        variantPriceCents = fallback.priceCents;
      }
    }

    const addons: OrderAddon[] = [];

    for (const rawAddonId of item.addon_ids ?? []) {
      const wanted = rawAddonId.toLowerCase();
      const addon = itemOptions?.addons.find((entry) => entry.id === wanted) ?? null;

      if (!addon) {
        return {
          ok: false,
          outcome: {
            kind: "not_found",
            errorCode: "option_not_found",
            details: { item_id: item.item_id, addon_ids: item.addon_ids },
          },
        };
      }

      addons.push({ id: addon.id, name: addon.name, price_cents: addon.priceCents });
    }

    resolved.push({ row, variantId, variantName, variantPriceCents, addons });
  }

  // 4. 辣度：只能选这道菜 spiceChoices 允许的值
  for (const item of items) {
    if (item.spice_level === undefined) {
      continue;
    }

    const allowed = options.get(item.item_id.toLowerCase())?.spiceChoices ?? [];

    if (!allowed.includes(item.spice_level)) {
      return {
        ok: false,
        outcome: {
          kind: "rejected_rule",
          errorCode: "spice_not_allowed",
          details: { item_id: item.item_id, allowed },
        },
      };
    }
  }

  // 5. 通过：算价（整数分）
  const priced: PricedLine[] = items.map((item, index) => {
    const entry = resolved[index]!;
    const addonCents = entry.addons.reduce((sum, addon) => sum + addon.price_cents, 0);
    const unitPriceCents = entry.variantPriceCents + addonCents;

    return {
      row: entry.row,
      quantity: item.quantity,
      unitPriceCents,
      subtotalCents: unitPriceCents * item.quantity,
      variantId: entry.variantId,
      variantName: entry.variantName,
      spiceLevel: item.spice_level ?? null,
      addons: entry.addons,
      lineKey: lineKeys[index]!,
    };
  });

  const totalCents = priced.reduce((sum, entry) => sum + entry.subtotalCents, 0);

  if (!Number.isSafeInteger(totalCents)) {
    throw new Error("total price overflow");
  }

  return { ok: true, priced, totalCents };
}

/** C23a：toOrderView 接受的一行（DB 行或内存里算出来的行） */
type OrderLineRow = {
  menuItemId: string;
  name: string;
  quantity: number;
  unitPriceCents: number;
  subtotalCents: number;
  note?: string | null;
  lineKey?: string | null;
  variantId?: string | null;
  variantName?: string | null;
  spiceLevel?: number | null;
  addons?: OrderAddon[];
  /** C23c：行级后厨状态（草稿行没有，是 null / undefined） */
  kitchenStatus?: string | null;
};

/**
 * C23d：下单前的**服务器复述**。每行 = 草稿里的一行，金额只来自服务器算出来的数。
 *
 * 样例：
 * ```
 * 请核对订单（2 位）：
 * 1. 水煮鱼 · 标准份 · 微辣 · 加豆腐 × 1，93 元
 * 2. 米饭 · 小碗 × 2，6 元
 * 共 2 道，合计 99 元。没问题请点下方「确认下单」。
 * ```
 * 没有规格/辣度/加料的行不多写东西（就 `菜名 × 份数，小计 元`）。
 */
export function renderOrderRecap(order: {
  party_size: number;
  items: Array<{
    name: string;
    quantity: number;
    subtotal_cents: number;
    note?: string;
    variant_name?: string;
    spice_label?: string;
    addons?: OrderAddon[];
  }>;
  total_cents: number;
  items_subtotal_cents?: number;
  service_fee_cents?: number;
  tax_cents?: number;
}): string {
  const lines = order.items.map((item, index) => {
    // 注意：这里用「 · 」分隔（账单 bill_text 用的是无空格的「·」，两者故意不同）
    const parts: string[] = [item.name];

    if (item.variant_name) {
      parts.push(item.variant_name);
    }

    if (item.spice_label) {
      parts.push(item.spice_label);
    }

    for (const addon of item.addons ?? []) {
      parts.push(addon.name);
    }

    const line = `${index + 1}. ${parts.join(" · ")} × ${item.quantity}，${formatYuan(item.subtotal_cents)} 元`;

    // 备注也是「这一行长什么样」的一部分（和 bill_text 的写法一致）
    return item.note ? `${line}（备注：${item.note}）` : line;
  });

  return [
    `请核对订单（${order.party_size} 位）：`,
    ...lines,
    // C24d：有服务费 / 税时才多一行拆分（都为 0 时逐字不变）
    ...((order.service_fee_cents ?? 0) > 0 || (order.tax_cents ?? 0) > 0
      ? [
          [
            `菜品小计 ${formatYuan(order.items_subtotal_cents ?? 0)} 元`,
            ...((order.service_fee_cents ?? 0) > 0 ? [`服务费 ${formatYuan(order.service_fee_cents ?? 0)} 元`] : []),
            ...((order.tax_cents ?? 0) > 0 ? [`税 ${formatYuan(order.tax_cents ?? 0)} 元`] : []),
          ].join("，"),
        ]
      : []),
    `共 ${order.items.length} 道，合计 ${formatYuan(order.total_cents)} 元。没问题请点下方「确认下单」。`,
  ].join("\n");
}

/** C23d：复述指纹 = recap_text 的 sha256 前 16 位（只用 Node 自带的 node:crypto，不加依赖） */
export function recapVersion(recapText: string): string {
  return createHash("sha256").update(recapText, "utf8").digest("hex").slice(0, 16);
}

export function toOrderView(
  order: {
    id: string;
    status: "draft" | "confirmed" | "cancelled" | KitchenOrderStatus;
    partySize: number;
    totalCents: number;
    confirmedAt?: Date | null;
    submittedAt?: Date | null;
    itemsSubtotalCents?: number | null;
    taxCents?: number | null;
    serviceFeeCents?: number | null;
  },
  lines: OrderLineRow[],
  now?: Date,
): OrderView {
  const serviceFeeCents = order.serviceFeeCents ?? 0;
  const taxCents = order.taxCents ?? 0;
  const items = lines.map((line) => {
    const item: OrderLineView = {
      item_id: line.menuItemId,
      name: line.name,
      quantity: line.quantity,
      unit_price_cents: line.unitPriceCents,
      subtotal_cents: line.subtotalCents,
    };

    if (line.note) {
      item.note = line.note;
    }

    const variantId = line.variantId ?? null;
    const spiceLevel = line.spiceLevel ?? null;
    const addons = line.addons ?? [];
    const hasOptions = variantId !== null || spiceLevel !== null || addons.length > 0;

    // 只在真有选项时多带这些字段 —— 没有任何选项的老订单 JSON 逐字不变
    if (hasOptions) {
      if (line.lineKey) {
        item.line_key = line.lineKey;
      }

      if (variantId) {
        item.variant_id = variantId;
      }

      if (line.variantName) {
        item.variant_name = line.variantName;
      }

      if (spiceLevel !== null) {
        item.spice_level = spiceLevel;
        item.spice_label = spiceLabel(spiceLevel);
      }

      if (addons.length > 0) {
        item.addons = addons.map((addon) => ({ ...addon }));
      }
    }

    // C23c：只有「已交厨房的单」的每一道才带后厨状态。
    // 必须同时看**整单状态**：order_items.kitchen_status 列有默认值 'queued'，
    // 草稿 / 窗内已确认单的行也是 'queued'，但不能对外显示（工具输出是内存里现算的行、
    // 没有这个字段，两边会不一致 —— C12 那条 toEqual 就是因此变红的）。
    if (
      isKitchenStatus(order.status) &&
      line.kitchenStatus &&
      isKitchenItemStatus(line.kitchenStatus)
    ) {
      // C24 复审：整单已到 ready / served（可取餐 / 已上菜）时，每道菜都按「已出餐」算，
      // 免得卡片写「已上菜」而每道还显示「待做」（老数据整单推进时没同步行状态）
      const lineStatus: KitchenItemStatus =
        order.status === "ready" || order.status === "served" ? "done" : line.kitchenStatus;
      item.kitchen_status = lineStatus;
      item.kitchen_label = KITCHEN_ITEM_LABEL_ZH[lineStatus];
    }

    return item;
  });

  const view: OrderView = {
    id: order.id,
    status: order.status,
    party_size: order.partySize,
    items,
    total_cents: order.totalCents,
    bill_text: renderOrderBillText(
      items.map((item) => ({
        name: item.name,
        quantity: item.quantity,
        subtotalCents: item.subtotal_cents,
        note: item.note,
        optionLabel: formatOptionLabel({
          variantName: item.variant_name,
          spiceLevel: item.spice_level,
          addons: item.addons,
        }),
      })),
      order.totalCents,
      { serviceFeeCents, taxCents },
    ),
  };

  if (serviceFeeCents > 0 || taxCents > 0) {
    view.items_subtotal_cents =
      order.itemsSubtotalCents ?? items.reduce((sum, item) => sum + item.subtotal_cents, 0);
    view.service_fee_cents = serviceFeeCents;
    view.tax_cents = taxCents;
  }

  // C23d：只有草稿带「下单前复述」（确认后的单不该再引导顾客点确认下单）
  if (order.status === "draft") {
    view.recap_text = renderOrderRecap(view);
    view.recap_version = recapVersion(view.recap_text);
  }

  if (order.confirmedAt) {
    view.confirmed_at = order.confirmedAt.toISOString();
    if (order.status === "confirmed" && now) {
      view.remaining_seconds = remainingEditSeconds(order.confirmedAt, now);
    }
  }

  if (order.submittedAt) {
    view.submitted_at = order.submittedAt.toISOString();
  }

  return view;
}

async function loadOrderLines(db: Db, orderId: string): Promise<OrderLineRow[]> {
  return db
    .select({
      menuItemId: orderItems.menuItemId,
      name: orderItems.name,
      quantity: orderItems.quantity,
      unitPriceCents: orderItems.unitPriceCents,
      subtotalCents: orderItems.subtotalCents,
      note: orderItems.note,
      lineKey: orderItems.lineKey,
      variantId: orderItems.variantId,
      variantName: orderItems.variantName,
      spiceLevel: orderItems.spiceLevel,
      addons: orderItems.addons,
      kitchenStatus: orderItems.kitchenStatus,
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId))
    .orderBy(asc(orderItems.sortOrder), asc(orderItems.id));
}

export type PromoteScope = {
  sessionId?: string;
  orderId?: string;
  restaurantId?: string;
};

/**
 * 懒提升：窗外 confirmed → submitted，submitted_at = confirmed_at + EDIT_WINDOW_MS。
 * 无 cron；调用方应在同一事务里先 promote 再业务读写。
 */
export async function promoteExpiredConfirmed(
  db: Db,
  scope: PromoteScope = {},
  now: Date = new Date(),
): Promise<string[]> {
  const filters = [eq(orders.status, "confirmed")];

  if (scope.sessionId) {
    filters.push(eq(orders.sessionId, scope.sessionId));
  }

  if (scope.orderId) {
    filters.push(eq(orders.id, scope.orderId));
  }

  if (scope.restaurantId) {
    filters.push(eq(orders.restaurantId, scope.restaurantId));
  }

  const rows = await db
    .select({ id: orders.id, confirmedAt: orders.confirmedAt })
    .from(orders)
    .where(and(...filters));

  const promoted: string[] = [];

  for (const row of rows) {
    if (!row.confirmedAt || isWithinEditWindow(row.confirmedAt, now)) {
      continue;
    }

    const submittedAt = new Date(row.confirmedAt.getTime() + EDIT_WINDOW_MS);
    const [updated] = await db
      .update(orders)
      .set({ status: "submitted", submittedAt })
      .where(and(eq(orders.id, row.id), eq(orders.status, "confirmed")))
      .returning({ id: orders.id });

    if (updated) {
      promoted.push(updated.id);
    }
  }

  return promoted;
}

export async function loadDraftOrder(db: Db, sessionId: string): Promise<OrderView | null> {
  const [row] = await db
    .select({
      id: orders.id,
      status: orders.status,
      partySize: orders.partySize,
      totalCents: orders.totalCents,
      ...PRICING_COLUMNS,
    })
    .from(orders)
    .where(and(eq(orders.sessionId, sessionId), eq(orders.status, "draft")))
    .limit(1);

  if (!row) {
    return null;
  }

  const lines = await loadOrderLines(db, row.id);
  return toOrderView(row, lines);
}

/** 本会话当前已确认、尚未提交的正式单（不论是否在 3 分钟窗内） */
export async function loadConfirmedOrder(
  db: Db,
  sessionId: string,
  now: Date = new Date(),
): Promise<OrderView | null> {
  await promoteExpiredConfirmed(db, { sessionId }, now);

  const [row] = await db
    .select({
      id: orders.id,
      status: orders.status,
      partySize: orders.partySize,
      totalCents: orders.totalCents,
      ...PRICING_COLUMNS,
      confirmedAt: orders.confirmedAt,
      submittedAt: orders.submittedAt,
    })
    .from(orders)
    .where(and(eq(orders.sessionId, sessionId), eq(orders.status, "confirmed")))
    .limit(1);

  if (!row) {
    return null;
  }

  const lines = await loadOrderLines(db, row.id);
  return toOrderView(row, lines, now);
}

/** 本会话已提交给厨房的单（只取 1 条；多单场景请用 loadSubmittedOrders） */
export async function loadSubmittedOrder(
  db: Db,
  sessionId: string,
  now: Date = new Date(),
): Promise<OrderView | null> {
  const list = await loadSubmittedOrders(db, sessionId, now);
  return list[0] ?? null;
}

/** 已提交订单摘要（顾客页列表 / 系统提示） */
export type SubmittedOrderSummary = {
  id: string;
  status: KitchenOrderStatus;
  progress_label: string;
  /** C23c：一共几道菜（一行 = 一道） */
  item_count: number;
  /** C23c：已经出餐几道 */
  served_count: number;
  /** C23c：按道显示的进度文案（全部上齐是「菜已上齐」） */
  progress_text: string;
  party_size: number;
  items: OrderLineView[];
  total_cents: number;
  bill_text: string;
  submitted_at?: string;
  /** C24c：顾客看到的阶段（只加字段） */
  stage: CustomerOrderStage;
  stage_label: string;
  /** C24d：只有服务费或税 > 0 时才带 */
  items_subtotal_cents?: number;
  service_fee_cents?: number;
  tax_cents?: number;
};

/** C23c：一张已提交单里「一共几道 / 已上几道」（一道 = 一行） */
function submittedLineCounts(items: OrderLineView[]): { itemCount: number; servedCount: number } {
  return {
    itemCount: items.length,
    servedCount: items.filter((item) => item.kitchen_status === "done").length,
  };
}

/** 本会话全部已提交给厨房的单（含进度态），按 submitted_at 降序 */
export async function loadSubmittedOrders(
  db: Db,
  sessionId: string,
  now: Date = new Date(),
): Promise<SubmittedOrderSummary[]> {
  await promoteExpiredConfirmed(db, { sessionId }, now);

  const rows = await db
    .select({
      id: orders.id,
      status: orders.status,
      partySize: orders.partySize,
      totalCents: orders.totalCents,
      ...PRICING_COLUMNS,
      confirmedAt: orders.confirmedAt,
      submittedAt: orders.submittedAt,
      acceptedAt: orders.acceptedAt,
    })
    .from(orders)
    .where(and(eq(orders.sessionId, sessionId), inArray(orders.status, [...KITCHEN_STATUSES])))
    .orderBy(desc(orders.submittedAt), desc(orders.createdAt));

  const result: SubmittedOrderSummary[] = [];

  for (const row of rows) {
    const lines = await loadOrderLines(db, row.id);
    const view = toOrderView(row, lines, now);
    const kitchenStatus = isKitchenStatus(view.status) ? view.status : "submitted";
    const lineStatuses = submittedLineCounts(view.items);
    result.push({
      id: view.id,
      status: kitchenStatus,
      progress_label: KITCHEN_STATUS_LABEL_ZH[kitchenStatus],
      item_count: lineStatuses.itemCount,
      served_count: lineStatuses.servedCount,
      progress_text: kitchenProgressText(lineStatuses.itemCount, lineStatuses.servedCount),
      party_size: view.party_size,
      items: view.items,
      total_cents: view.total_cents,
      bill_text: view.bill_text,
      ...(view.submitted_at ? { submitted_at: view.submitted_at } : {}),
      stage: customerOrderStage(row) ?? "pending_staff",
      stage_label: customerStageLabel(row) ?? CUSTOMER_STAGE_LABEL_ZH.pending_staff,
      ...(view.service_fee_cents !== undefined
        ? {
            items_subtotal_cents: view.items_subtotal_cents,
            service_fee_cents: view.service_fee_cents,
            tax_cents: view.tax_cents,
          }
        : {}),
    });
  }

  return result;
}

/** C24c：顾客订单状态页的视图（订单视图 + 阶段 + 接单时间 + 取消原因） */
export type CustomerOrderStatusView = OrderView & {
  stage: CustomerOrderStage;
  stage_label: string;
  accepted_at: string | null;
  cancelled_by: "customer" | "staff" | null;
  staff_cancel_reason: string | null;
};

/**
 * C24c：`GET /api/sessions/:sessionId/orders/:orderId` —— 只读。
 * 按 sessionId 校验 orders.session_id；别桌 / 随机 / 非 uuid / 草稿 → null（HTTP 404）。
 */
export async function loadSessionOrderStatus(
  db: Db,
  sessionId: string,
  orderId: string,
  now: Date = new Date(),
): Promise<CustomerOrderStatusView | null> {
  if (!UUID_PATTERN.test(orderId) || !UUID_PATTERN.test(sessionId)) {
    return null;
  }

  await promoteExpiredConfirmed(db, { sessionId }, now);

  const [row] = await db
    .select({
      id: orders.id,
      status: orders.status,
      partySize: orders.partySize,
      totalCents: orders.totalCents,
      ...PRICING_COLUMNS,
      confirmedAt: orders.confirmedAt,
      submittedAt: orders.submittedAt,
      acceptedAt: orders.acceptedAt,
      cancelledBy: orders.cancelledBy,
      staffCancelReason: orders.staffCancelReason,
    })
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.sessionId, sessionId)))
    .limit(1);

  const stage = row ? customerOrderStage(row) : null;
  if (!row || !stage) {
    return null;
  }

  const lines = await loadOrderLines(db, row.id);
  const view = toOrderView(row, lines, now);
  // C24 复审：已交厨房的单带上按道进度（和聊天卡片同一套：每道 kitchen_label + 「菜已上齐」）
  const lineCounts = isKitchenStatus(row.status) ? submittedLineCounts(view.items) : null;
  return {
    ...view,
    ...(lineCounts
      ? {
          item_count: lineCounts.itemCount,
          served_count: lineCounts.servedCount,
          progress_text: kitchenProgressText(lineCounts.itemCount, lineCounts.servedCount),
        }
      : {}),
    stage,
    stage_label: customerStageLabel(row) ?? CUSTOMER_STAGE_LABEL_ZH[stage],
    accepted_at: row.acceptedAt ? row.acceptedAt.toISOString() : null,
    cancelled_by: row.cancelledBy === "staff" || row.cancelledBy === "customer" ? row.cancelledBy : null,
    staff_cancel_reason: row.cancelledBy === "staff" ? (row.staffCancelReason ?? null) : null,
  };
}

/**
 * C24 复审：本会话被取消的正式单（确认过的单，或店员取消的），给聊天里的订单卡片用。
 * 刷新页面后卡片仍在，显示「已取消」/「店里取消了这单」+ 原因；文案和状态页同一套（loadSessionOrderStatus）。
 */
export async function loadCancelledOrders(
  db: Db,
  sessionId: string,
  now: Date = new Date(),
): Promise<CustomerOrderStatusView[]> {
  if (!UUID_PATTERN.test(sessionId)) return [];
  const rows = await db
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.sessionId, sessionId),
        eq(orders.status, "cancelled"),
        or(isNotNull(orders.confirmedAt), eq(orders.cancelledBy, "staff")),
      ),
    )
    .orderBy(desc(orders.cancelledAt), desc(orders.createdAt))
    .limit(10);
  const result: CustomerOrderStatusView[] = [];
  for (const row of rows) {
    const view = await loadSessionOrderStatus(db, sessionId, row.id, now);
    if (view) result.push(view);
  }
  return result;
}

/**
 * GET draft-order 用：优先草稿；否则懒提升后返回窗内 confirmed。
 * submitted 一律走 submitted_orders，不回 cancelled。
 */
export async function loadCustomerOrderView(
  db: Db,
  sessionId: string,
  now: Date = new Date(),
): Promise<OrderView | null> {
  const draft = await loadDraftOrder(db, sessionId);

  if (draft) {
    return draft;
  }

  await promoteExpiredConfirmed(db, { sessionId }, now);

  return loadConfirmedOrder(db, sessionId, now);
}

/** 本会话正式单的 confirmed_at（没有正式单 → null） */
export async function loadConfirmedAt(db: Db, sessionId: string): Promise<Date | null> {
  const [row] = await db
    .select({ confirmedAt: orders.confirmedAt })
    .from(orders)
    .where(and(eq(orders.sessionId, sessionId), eq(orders.status, "confirmed")))
    .limit(1);

  return row?.confirmedAt ?? null;
}

/** 本轮取消的草稿：cancelled_at >= since，按取消时间倒序取 1 条 */
export async function loadCancelledOrderSince(
  db: Db,
  sessionId: string,
  since: Date,
): Promise<OrderView | null> {
  const [row] = await db
    .select({
      id: orders.id,
      status: orders.status,
      partySize: orders.partySize,
      totalCents: orders.totalCents,
      ...PRICING_COLUMNS,
    })
    .from(orders)
    .where(
      and(eq(orders.sessionId, sessionId), eq(orders.status, "cancelled"), gte(orders.cancelledAt, since)),
    )
    .orderBy(desc(orders.cancelledAt))
    .limit(1);

  if (!row) {
    return null;
  }

  const lines = await loadOrderLines(db, row.id);
  return toOrderView(row, lines);
}

function itemValues(
  orderId: string,
  priced: PricedLine[],
): Array<{
  orderId: string;
  menuItemId: string;
  name: string;
  quantity: number;
  unitPriceCents: number;
  subtotalCents: number;
  note: string | null;
  variantId: string | null;
  variantName: string | null;
  spiceLevel: number | null;
  addons: OrderAddon[];
  lineKey: string;
  sortOrder: number;
}> {
  return priced.map((entry, index) => ({
    orderId,
    menuItemId: entry.row.id,
    name: entry.row.name,
    quantity: entry.quantity,
    unitPriceCents: entry.unitPriceCents,
    subtotalCents: entry.subtotalCents,
    note: entry.note ?? null,
    variantId: entry.variantId,
    variantName: entry.variantName,
    spiceLevel: entry.spiceLevel,
    addons: entry.addons,
    lineKey: entry.lineKey,
    sortOrder: index,
  }));
}

/** C23a：把核算好的一行转成 toOrderView 要的形状 */
function pricedToLineRow(entry: PricedLine): OrderLineRow {
  return {
    menuItemId: entry.row.id,
    name: entry.row.name,
    quantity: entry.quantity,
    unitPriceCents: entry.unitPriceCents,
    subtotalCents: entry.subtotalCents,
    note: entry.note ?? null,
    lineKey: entry.lineKey,
    variantId: entry.variantId,
    variantName: entry.variantName,
    spiceLevel: entry.spiceLevel,
    addons: entry.addons,
  };
}

/** C24b：没发布 / 不在供应时间 → 工具结果 `item_not_available_now`（details 只有菜名、原因、供应时间） */
function notAvailableNowOutcome(item: UnservableItem): ToolOutcome {
  const details: Record<string, unknown> = {
    item_id: item.item_id,
    name: item.name,
    reason: item.reason,
  };
  if (item.available_from) details.available_from = item.available_from;
  if (item.available_to) details.available_to = item.available_to;
  return { kind: "rejected_rule", errorCode: "item_not_available_now", details };
}

/**
 * 模型只能走到这里：为本会话新建一张草稿。
 * 已有草稿 → draft_exists（不替换）；已有未提交 confirmed → confirm_pending。
 * submitted / cancelled 不占位。价格全部按菜单重算。
 */
export async function createDraftOrder(
  db: Db,
  context: ToolContext,
  args: DraftOrderArgs,
  now: Date = new Date(),
): Promise<ToolOutcome> {
  try {
    return await db.transaction(async (tx) => {
      // 锁会话行：同一会话的建草稿 / 确认排队，不挡往 messages 插行
      await tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(eq(sessions.id, context.sessionId))
        .for("no key update");

      await promoteExpiredConfirmed(tx as unknown as Db, { sessionId: context.sessionId });

      const [existingDraft] = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.sessionId, context.sessionId), eq(orders.status, "draft")))
        .limit(1);

      if (existingDraft) {
        return {
          kind: "rejected_rule" as const,
          errorCode: "draft_exists",
          details: { order_id: existingDraft.id },
        };
      }

      const [pendingConfirmed] = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.sessionId, context.sessionId), eq(orders.status, "confirmed")))
        .limit(1);

      if (pendingConfirmed) {
        return {
          kind: "rejected_rule" as const,
          errorCode: "confirm_pending",
          details: { order_id_tail: pendingConfirmed.id.slice(-6) },
        };
      }

      // C24b：没发布 / 不在供应时间的菜，服务器直接拒（不靠前端藏）
      const unservable = await findUnservableItem(
        tx as unknown as Db,
        context.restaurantId,
        args.items.map((item) => item.item_id),
        now,
      );

      if (unservable) {
        return notAvailableNowOutcome(unservable);
      }

      const rows = await loadPricedItems(
        tx as unknown as Db,
        context.restaurantId,
        args.items.map((item) => item.item_id),
      );
      const options = await loadItemOptions(
        tx as unknown as Db,
        context.restaurantId,
        args.items.map((item) => item.item_id),
      );
      const priced = evaluateLineItems(args.items, rows, options);

      if (!priced.ok) {
        return priced.outcome;
      }

      // C23b：提前检查今日售罄 / 份数（不占份数，最终以确认时扣份为准）
      const stockCheck = await precheckStock(
        tx as unknown as Db,
        context.restaurantId,
        priced.priced.map((entry) => ({
          itemId: entry.row.id,
          name: entry.row.name,
          quantity: entry.quantity,
        })),
        stockBusinessDate(now),
      );

      if (stockCheck.status === "sold_out") {
        return {
          kind: "rejected_rule" as const,
          errorCode: "sold_out",
          details: { items: stockCheck.items, alternatives: stockCheck.alternatives },
        };
      }

      if (stockCheck.status === "not_enough_left") {
        return {
          kind: "rejected_rule" as const,
          errorCode: "not_enough_left",
          details: {
            item_id: stockCheck.item_id,
            name: stockCheck.name,
            remaining: stockCheck.remaining,
          },
        };
      }

      // C24d：金额只由 order-pricing 一处算（费率从店铺读）
      const rates = await loadRestaurantRates(tx as unknown as Db, context.restaurantId);
      const pricing = priceOrder({
        lineSubtotals: priced.priced.map((entry) => entry.subtotalCents),
        ...rates,
      });
      const pricingCols = pricingColumns(pricing, rates);

      const [created] = await tx
        .insert(orders)
        .values({
          sessionId: context.sessionId,
          restaurantId: context.restaurantId,
          tableId: context.tableId,
          status: "draft",
          partySize: args.party_size,
          ...pricingCols,
        })
        .returning({ id: orders.id });

      if (!created) {
        throw new Error("draft insert failed");
      }

      // 备注按**行**对应（同一道菜可以出现多行、选项不同），和 updateDraftOrder 一致
      const withNotes: PricedLine[] = priced.priced.map((entry, index) => ({
        ...entry,
        note: normalizeNote(args.items[index]?.note),
      }));

      await tx.insert(orderItems).values(itemValues(created.id, withNotes));

      return {
        kind: "ok" as const,
        data: toOrderView(
          {
            id: created.id,
            status: "draft",
            partySize: args.party_size,
            ...pricingCols,
          },
          withNotes.map(pricedToLineRow),
        ),
      };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { kind: "rejected_rule", errorCode: "draft_exists" };
    }

    throw error;
  }
}

/** C23a：get_draft_order 交回模型的一行（真正有选项时才多带选项字段） */
function toolLineEntry(item: OrderLineView): Record<string, unknown> {
  const entry: Record<string, unknown> = {
    item_id: item.item_id,
    name: item.name,
    quantity: item.quantity,
    unit_price_cents: item.unit_price_cents,
    subtotal_cents: item.subtotal_cents,
  };

  if (item.note !== undefined) {
    entry.note = item.note;
  }

  if (item.line_key !== undefined) {
    entry.line_key = item.line_key;
  }

  if (item.variant_id !== undefined) {
    entry.variant_id = item.variant_id;
  }

  if (item.variant_name !== undefined) {
    entry.variant_name = item.variant_name;
  }

  if (item.spice_level !== undefined) {
    entry.spice_level = item.spice_level;
    entry.spice_label = item.spice_label;
  }

  if (item.addons !== undefined) {
    entry.addons = item.addons;
  }

  return entry;
}

/** 只读：本会话可操作单快照（草稿，或窗内已确认单）；无可操作单 → no_draft */
export async function getDraftOrderForTool(
  db: Db,
  context: ToolContext,
  now: Date = new Date(),
): Promise<ToolOutcome> {
  return db.transaction(async (tx) => {
    await promoteExpiredConfirmed(tx as unknown as Db, { sessionId: context.sessionId }, now);

    const draft = await loadDraftOrder(tx as unknown as Db, context.sessionId);

    if (draft) {
      return {
        kind: "ok" as const,
        data: {
          items: draft.items.map(toolLineEntry),
          total_cents: draft.total_cents,
          status: "draft" as const,
          editable: true,
          // C23d：模型回答里要逐字照抄这段复述
          recap_text: draft.recap_text ?? renderOrderRecap(draft),
        },
      };
    }

    const [confirmed] = await tx
      .select({
        id: orders.id,
        status: orders.status,
        partySize: orders.partySize,
        totalCents: orders.totalCents,
        ...PRICING_COLUMNS,
        confirmedAt: orders.confirmedAt,
      })
      .from(orders)
      .where(and(eq(orders.sessionId, context.sessionId), eq(orders.status, "confirmed")))
      .limit(1);

    if (confirmed?.confirmedAt && isWithinEditWindow(confirmed.confirmedAt, now)) {
      const lines = await loadOrderLines(tx as unknown as Db, confirmed.id);
      const view = toOrderView(confirmed, lines, now);

      return {
        kind: "ok" as const,
        data: {
          items: view.items.map(toolLineEntry),
          total_cents: view.total_cents,
          status: "confirmed" as const,
          confirmed_at: confirmed.confirmedAt.toISOString(),
          remaining_seconds: remainingEditSeconds(confirmed.confirmedAt, now),
          editable: true,
        },
      };
    }

    return { kind: "not_found" as const, errorCode: "no_draft" };
  });
}

/**
 * 整张替换本会话草稿；无草稿时，窗内已确认单也可整单替换（status 仍为 confirmed）。
 * 订单 id / party_size / confirmed_at 不变；价格按当前菜单重算。
 */
export async function updateDraftOrder(
  db: Db,
  context: ToolContext,
  args: UpdateDraftOrderArgs,
  now: Date = new Date(),
): Promise<ToolOutcome> {
  return db.transaction(async (tx) => {
    await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, context.sessionId))
      .for("no key update");

    await promoteExpiredConfirmed(tx as unknown as Db, { sessionId: context.sessionId }, now);

    const [draft] = await tx
      .select({
        id: orders.id,
        partySize: orders.partySize,
      })
      .from(orders)
      .where(and(eq(orders.sessionId, context.sessionId), eq(orders.status, "draft")))
      .for("update")
      .limit(1);

    const [confirmed] = !draft
      ? await tx
          .select({
            id: orders.id,
            partySize: orders.partySize,
            totalCents: orders.totalCents,
            ...PRICING_COLUMNS,
            confirmedAt: orders.confirmedAt,
          })
          .from(orders)
          .where(and(eq(orders.sessionId, context.sessionId), eq(orders.status, "confirmed")))
          .for("update")
          .limit(1)
      : [undefined];

    if (!draft && confirmed) {
      if (!confirmed.confirmedAt || !isWithinEditWindow(confirmed.confirmedAt, now)) {
        return { kind: "rejected_rule" as const, errorCode: "order_locked" };
      }
    }

    if (!draft && !confirmed) {
      const [submitted] = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.sessionId, context.sessionId), inArray(orders.status, [...KITCHEN_STATUSES])))
        .limit(1);

      if (submitted) {
        return { kind: "rejected_rule" as const, errorCode: "order_locked" };
      }

      return { kind: "rejected_rule" as const, errorCode: "no_draft" };
    }

    const target = draft ?? confirmed;

    if (!target) {
      return { kind: "rejected_rule" as const, errorCode: "no_draft" };
    }

    // C24b：没发布 / 不在供应时间的菜，改草稿也拒
    const unservable = await findUnservableItem(
      tx as unknown as Db,
      context.restaurantId,
      args.items.map((item) => item.item_id),
      now,
    );

    if (unservable) {
      return notAvailableNowOutcome(unservable);
    }

    const rows = await loadPricedItems(
      tx as unknown as Db,
      context.restaurantId,
      args.items.map((item) => item.item_id),
    );
    const options = await loadItemOptions(
      tx as unknown as Db,
      context.restaurantId,
      args.items.map((item) => item.item_id),
    );
    const priced = evaluateLineItems(args.items, rows, options);

    if (!priced.ok) {
      return priced.outcome;
    }

    // 备注按**行**对应（同一道菜可以出现多行、选项不同），所以按参数顺序取，不按菜品 id
    const withNotes: PricedLine[] = priced.priced.map((entry, index) => ({
      ...entry,
      note: normalizeNote(args.items[index]?.note),
    }));

    // C23d：改窗内已确认单时，先把「这一单自己已经占住的份数」查出来 ——
    // 提前检查要把它减掉（不然「剩 2 份、自己占了 2 份、想改成 1 份」会被误判成卖完 / 售罄）。
    const businessDate = stockBusinessDate(now);
    let heldByOrder: Map<string, number> | null = null;
    let originalStockDate: string | null = null;
    let originalHeld: Array<{ itemId: string; quantity: number }> | null = null;

    if (!draft && confirmed) {
      const [originalOrder] = await tx
        .select({ stockDate: orders.stockDate })
        .from(orders)
        .where(eq(orders.id, target.id))
        .limit(1);
      const originalLines = await loadOrderLines(tx as unknown as Db, target.id);

      if (originalOrder?.stockDate && originalLines.length > 0) {
        // C23f：**退份数按原单占的那一天退**，不管是不是今天。
        // 23:59 确认、00:01 改单时 stock_date 是昨天，之前只认「== 今天」就永远退不回去，
        // 而 stock_date 不管怎样都会被清空 —— 昨天那份就凭空消失了。
        originalStockDate = originalOrder.stockDate;
        originalHeld = originalLines.map((line) => ({
          itemId: line.menuItemId.toLowerCase(),
          quantity: line.quantity,
        }));

        // 但「提前检查」看的是**今天**的库存：只有原单占的也是今天，
        // 才把这单自己占的份数算回可用；否则直接按今天的剩余查。
        if (originalOrder.stockDate === businessDate) {
          heldByOrder = new Map<string, number>();

          for (const entry of originalHeld) {
            heldByOrder.set(entry.itemId, (heldByOrder.get(entry.itemId) ?? 0) + entry.quantity);
          }
        }
      }
    }

    // C23b：提前检查新单里的菜今天还够不够（售罄 / 不够 → 原单一个字段都不动）
    const stockCheck = await precheckStock(
      tx as unknown as Db,
      context.restaurantId,
      priced.priced.map((entry) => ({
        itemId: entry.row.id,
        name: entry.row.name,
        quantity: entry.quantity,
      })),
      businessDate,
      heldByOrder ? { heldByOrder } : {},
    );

    if (stockCheck.status === "sold_out") {
      return {
        kind: "rejected_rule" as const,
        errorCode: "sold_out",
        details: { items: stockCheck.items, alternatives: stockCheck.alternatives },
      };
    }

    if (stockCheck.status === "not_enough_left") {
      return {
        kind: "rejected_rule" as const,
        errorCode: "not_enough_left",
        details: {
          item_id: stockCheck.item_id,
          name: stockCheck.name,
          remaining: stockCheck.remaining,
        },
      };
    }

    // C23b：改的是「窗内已确认单」→ 把原单占的份数全部退回、清空 stock_date
    //（C23d 会让这单退回草稿，等顾客再次确认时重新扣）
    // C23f：退回用**原单 stock_date 那一天**，跨午夜也退得回去。
    if (!draft && confirmed && originalStockDate && originalHeld) {
      await releaseStockForOrder(
        tx as unknown as Db,
        context.restaurantId,
        originalHeld,
        originalStockDate,
        now,
      );
    }

    // C23d：改的是「窗内已确认单」→ 这单退回草稿（confirmed_at 清空、份数已在上一步全部退回），
    // 必须顾客**再点一次「确认下单」**才算数：180 秒窗口重新开始、份数重新扣。
    const returningToDraft = !draft && confirmed !== undefined;

    // C24d：金额只由 order-pricing 一处算（费率从店铺读）
    const rates = await loadRestaurantRates(tx as unknown as Db, context.restaurantId);
    const pricingCols = pricingColumns(
      priceOrder({ lineSubtotals: priced.priced.map((entry) => entry.subtotalCents), ...rates }),
      rates,
    );

    await tx.delete(orderItems).where(eq(orderItems.orderId, target.id));
    await tx.insert(orderItems).values(itemValues(target.id, withNotes));
    await tx
      .update(orders)
      .set(
        returningToDraft
          ? { ...pricingCols, stockDate: null, status: "draft", confirmedAt: null }
          : { ...pricingCols, stockDate: null },
      )
      .where(eq(orders.id, target.id));

    // 无论是原来就是草稿、还是从窗内正式单退回来，结果都是草稿
    const view = toOrderView(
      {
        id: target.id,
        status: "draft",
        partySize: target.partySize,
        ...pricingCols,
      },
      withNotes.map(pricedToLineRow),
    );

    let data: unknown = view;

    if (returningToDraft && confirmed) {
      data = {
        ...view,
        reconfirm_required: true,
        previous_total_cents: confirmed.totalCents,
      };
    }

    return { kind: "ok" as const, data };
  });
}

/**
 * C23d：AI 调 `cancel_draft_order` **只发起取消请求，不改任何数据**。
 *
 * 规则和以前一样（没有可取消的草稿/窗内正式单 → no_draft；已送厨房 → order_locked），
 * 通过时返回 `cancel_pending: true` + 订单信息 + 复述。真正取消由顾客点「确认取消」
 * 走 `POST /api/sessions/:sessionId/orders/:orderId/cancel`（见 `cancelOrderByCustomer`）。
 */
export async function cancelDraftOrder(
  db: Db,
  context: ToolContext,
  now: Date = new Date(),
): Promise<ToolOutcome> {
  return db.transaction(async (tx) => {
    await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, context.sessionId))
      .for("no key update");

    await promoteExpiredConfirmed(tx as unknown as Db, { sessionId: context.sessionId }, now);

    const [draft] = await tx
      .select({
        id: orders.id,
        partySize: orders.partySize,
        totalCents: orders.totalCents,
        ...PRICING_COLUMNS,
      })
      .from(orders)
      .where(and(eq(orders.sessionId, context.sessionId), eq(orders.status, "draft")))
      .for("update")
      .limit(1);

    const [confirmed] = !draft
      ? await tx
          .select({
            id: orders.id,
            partySize: orders.partySize,
            totalCents: orders.totalCents,
            ...PRICING_COLUMNS,
            confirmedAt: orders.confirmedAt,
          })
          .from(orders)
          .where(and(eq(orders.sessionId, context.sessionId), eq(orders.status, "confirmed")))
          .for("update")
          .limit(1)
      : [undefined];

    if (!draft && confirmed) {
      if (!confirmed.confirmedAt || !isWithinEditWindow(confirmed.confirmedAt, now)) {
        return { kind: "rejected_rule" as const, errorCode: "order_locked" };
      }
    }

    if (!draft && !confirmed) {
      const [submitted] = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.sessionId, context.sessionId), inArray(orders.status, [...KITCHEN_STATUSES])))
        .limit(1);

      if (submitted) {
        return { kind: "rejected_rule" as const, errorCode: "order_locked" };
      }

      return { kind: "rejected_rule" as const, errorCode: "no_draft" };
    }

    const target = draft ?? confirmed;

    if (!target) {
      return { kind: "rejected_rule" as const, errorCode: "no_draft" };
    }

    const status: "draft" | "confirmed" = draft ? "draft" : "confirmed";
    const lines = await loadOrderLines(tx as unknown as Db, target.id);
    const view = toOrderView(
      {
        id: target.id,
        status,
        partySize: target.partySize,
        totalCents: target.totalCents,
      },
      lines,
    );

    return {
      kind: "ok" as const,
      data: {
        cancel_pending: true,
        order_id: target.id,
        status,
        total_cents: target.totalCents,
        recap_text: renderOrderRecap(view),
      },
    };
  });
}

export type CancelOrderResult =
  | { status: "ok"; order: OrderView }
  | { status: "order_not_found" }
  /** 已经是 cancelled 了（再点一次不重复退份数） */
  | { status: "order_cancelled" }
  /** 已经送进厨房（含等待期间过了 180 秒被自动送厨房） */
  | { status: "order_locked" };

/**
 * C23d：顾客点「确认取消」—— 只有这条路真的取消。
 *
 * 请求体在路由层已经要求为空；这里按 `sessionId` 校验这单属于这桌（别桌的 → not_found）。
 * 窗内已确认单取消时按 `stock_date` 把份数退回去；已经是 cancelled 的不重复退。
 */
export async function cancelOrderByCustomer(
  db: Db,
  sessionId: string,
  orderId: string,
  now: Date = new Date(),
): Promise<CancelOrderResult> {
  if (!UUID_PATTERN.test(orderId)) {
    return { status: "order_not_found" };
  }

  return db.transaction(async (tx) => {
    await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .for("no key update");

    await promoteExpiredConfirmed(tx as unknown as Db, { sessionId }, now);

    const [row] = await tx
      .select({
        id: orders.id,
        sessionId: orders.sessionId,
        restaurantId: orders.restaurantId,
        status: orders.status,
        partySize: orders.partySize,
        totalCents: orders.totalCents,
        ...PRICING_COLUMNS,
        stockDate: orders.stockDate,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .for("update")
      .limit(1);

    if (!row || row.sessionId !== sessionId) {
      return { status: "order_not_found" };
    }

    if (row.status === "cancelled") {
      return { status: "order_cancelled" };
    }

    if (isKitchenStatus(row.status)) {
      return { status: "order_locked" };
    }

    if (row.status !== "draft" && row.status !== "confirmed") {
      return { status: "order_not_found" };
    }

    const lines = await loadOrderLines(tx as unknown as Db, row.id);

    // 窗内正式单占过份数 → 按当初那一天退回；草稿没占过，不用退
    if (row.status === "confirmed" && row.stockDate && lines.length > 0) {
      await releaseStockForOrder(
        tx as unknown as Db,
        row.restaurantId,
        lines.map((line) => ({ itemId: line.menuItemId, quantity: line.quantity })),
        row.stockDate,
        now,
      );
    }

    const [updated] = await tx
      .update(orders)
      .set({ status: "cancelled", cancelledAt: now, cancelledBy: "customer" })
      .where(and(eq(orders.id, row.id), eq(orders.status, row.status)))
      .returning({ id: orders.id });

    // 并发下被别人改成厨房态（比如刚过了窗被自动送厨房）→ 当锁住处理
    if (!updated) {
      return { status: "order_locked" };
    }

    return {
      status: "ok",
      order: toOrderView(
        {
          id: row.id,
          status: "cancelled",
          partySize: row.partySize,
          totalCents: row.totalCents,
        },
        lines,
      ),
    };
  });
}

export type ConfirmOrderResult =
  | { status: "ok"; order: OrderView }
  | { status: "order_not_found" }
  | { status: "already_confirmed" }
  | { status: "order_cancelled" }
  | { status: "order_already_confirmed" }
  | { status: "confirm_pending" }
  | { status: "restaurant_closed" }
  /** C23d：带了 X-Recap-Version 但和服务器当前草稿算出来的不一致 → 顾客要重新核对 */
  | { status: "recap_stale" }
  | { status: "item_unavailable"; item_ids: string[] }
  | { status: "price_changed"; item_ids: string[] }
  /** C23b：确认那一刻有菜今天卖完了 / 份数不够；整单没猜，份数一份没扣 */
  | {
      status: "sold_out";
      items: Array<{ item_id: string; name: string; remaining: number | null }>;
      alternatives: StockAlternative[];
    };

/**
 * 顾客点确认：对照草稿快照和当前菜单，通过才改成正式单。
 *
 * 不重算、不改草稿行和 total_cents。请求体在路由里已经要求为空。
 */
export async function confirmDraftOrder(
  db: Db,
  sessionId: string,
  orderId: string,
  options: { restaurantOpen: boolean; now?: Date; recapVersion?: string },
): Promise<ConfirmOrderResult> {
  if (!UUID_PATTERN.test(orderId)) {
    return { status: "order_not_found" };
  }

  const now = options.now ?? new Date();
  // 事务里扣份数失败时会抛出去（事务回滚），事务外 catch 用这个餐厅挑替代菜
  let conflictRestaurantId: string | null = null;

  // 显式写返回类型：末尾挂了 .catch() 之后，回调里的字面量不再有上下文类型，status 会被推成 string
  return db.transaction(async (tx): Promise<ConfirmOrderResult> => {
    // 先锁会话、再锁订单：和 createDraftOrder 顺序一致，避免死锁
    await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .for("no key update");

    const [row] = await tx
      .select({
        id: orders.id,
        sessionId: orders.sessionId,
        restaurantId: orders.restaurantId,
        status: orders.status,
        partySize: orders.partySize,
        totalCents: orders.totalCents,
        ...PRICING_COLUMNS,
        taxRateBp: orders.taxRateBp,
        serviceFeeBp: orders.serviceFeeBp,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .for("update")
      .limit(1);

    if (!row || row.sessionId !== sessionId) {
      return { status: "order_not_found" };
    }

    if (row.status === "confirmed") {
      return { status: "already_confirmed" };
    }

    if (isKitchenStatus(row.status)) {
      return { status: "already_confirmed" };
    }

    if (row.status === "cancelled") {
      return { status: "order_cancelled" };
    }

    // 同时最多一张未提交 confirmed；已有另一张 confirmed → confirm_pending。submitted 不挡。
    const [otherConfirmed] = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.sessionId, sessionId),
          eq(orders.status, "confirmed"),
          ne(orders.id, orderId),
        ),
      )
      .limit(1);

    if (otherConfirmed) {
      return { status: "confirm_pending" };
    }

    if (!options.restaurantOpen) {
      return { status: "restaurant_closed" };
    }

    const lines = await loadOrderLines(tx as unknown as Db, row.id);

    // C23d：顾客点确认时带了复述指纹 —— 和服务器按当前草稿算出来的不一致就拒掉。
    // 没带这个头时照旧（向后兼容老测试和外部调用）。
    if (options.recapVersion) {
      const recapOfNow = toOrderView(
        {
          id: row.id,
          status: "draft",
          partySize: row.partySize,
          totalCents: row.totalCents,
          itemsSubtotalCents: row.itemsSubtotalCents,
          taxCents: row.taxCents,
          serviceFeeCents: row.serviceFeeCents,
        },
        lines,
      ).recap_version;

      if (options.recapVersion !== recapOfNow) {
        return { status: "recap_stale" };
      }
    }

    // C24b：确认那一刻再查一次发布开关和供应时间（11:59 建的草稿 14:01 确认也要拒）
    const unservable = await findUnservableItem(
      tx as unknown as Db,
      row.restaurantId,
      lines.map((line) => line.menuItemId),
      now,
    );

    if (unservable) {
      return { status: "item_unavailable", item_ids: [unservable.item_id.toLowerCase()] };
    }

    const current = await loadPricedItems(
      tx as unknown as Db,
      row.restaurantId,
      lines.map((line) => line.menuItemId),
    );
    const itemOptions = await loadItemOptions(
      tx as unknown as Db,
      row.restaurantId,
      lines.map((line) => line.menuItemId),
    );
    const byId = new Map<string, PricedItem>();

    for (const item of current) {
      byId.set(item.id, item);
    }

    const unavailable = lines
      .filter((line) => !byId.has(line.menuItemId.toLowerCase()))
      .map((line) => line.menuItemId.toLowerCase());

    if (unavailable.length > 0) {
      return { status: "item_unavailable", item_ids: unavailable };
    }

    // C23a：按**当前**规格价 + 加料价重算单价。
    // 规格/加料被停用或下架 → item_unavailable；现价和快照不一致 → price_changed。
    const disabledOptions: string[] = [];
    const changed: string[] = [];

    for (const line of lines) {
      const itemId = line.menuItemId.toLowerCase();
      const item = byId.get(itemId);

      if (!item) {
        continue;
      }

      const lineOptions = itemOptions.get(itemId);
      let unit = item.priceCents;

      if (line.variantId) {
        const variant =
          lineOptions?.variants.find((entry) => entry.id === line.variantId) ?? null;

        if (!variant) {
          disabledOptions.push(itemId);
          continue;
        }

        unit = variant.priceCents;
      }

      let addonMissing = false;

      for (const addon of line.addons ?? []) {
        const found = lineOptions?.addons.find((entry) => entry.id === addon.id) ?? null;

        if (!found) {
          addonMissing = true;
          break;
        }

        unit += found.priceCents;
      }

      if (addonMissing) {
        disabledOptions.push(itemId);
        continue;
      }

      if (unit !== line.unitPriceCents) {
        changed.push(itemId);
      }
    }

    if (disabledOptions.length > 0) {
      return { status: "item_unavailable", item_ids: [...new Set(disabledOptions)] };
    }

    if (changed.length > 0) {
      return { status: "price_changed", item_ids: [...new Set(changed)] };
    }

    // C24d：费率在草稿之后被店里改了 → 按新费率重算这张草稿（金额变了），本次 409 price_changed，
    // 顾客看到新金额再点一次「确认下单」才按新费率成交。
    const rates = await loadRestaurantRates(tx as unknown as Db, row.restaurantId);
    const pricing = priceOrder({ lineSubtotals: lines.map((line) => line.subtotalCents), ...rates });
    const pricingCols = pricingColumns(pricing, rates);

    if (
      rates.taxRateBp !== row.taxRateBp ||
      rates.serviceFeeBp !== row.serviceFeeBp ||
      pricing.total_cents !== row.totalCents
    ) {
      await tx
        .update(orders)
        .set(pricingCols)
        .where(and(eq(orders.id, row.id), eq(orders.status, "draft")));
      return { status: "price_changed", item_ids: [] };
    }

    // C23b：价格全过了才扣份数。任何一道扣不动 → reserveStockForOrder 抛 StockConflictError
    // → 整个事务回滚（前面已扣的份数也一起退回去），份数一份都不留。
    conflictRestaurantId = row.restaurantId;
    const businessDate = stockBusinessDate(now);
    const reservedAny = await reserveStockForOrder(
      tx as unknown as Db,
      row.restaurantId,
      lines.map((line) => ({
        itemId: line.menuItemId,
        name: line.name,
        quantity: line.quantity,
      })),
      businessDate,
      now,
    );

    const [updated] = await tx
      .update(orders)
      .set({
        status: "confirmed",
        confirmedAt: now,
        stockDate: reservedAny ? businessDate : null,
        // C24d：确认那一刻冻结费率和三项金额
        ...pricingCols,
      })
      .where(and(eq(orders.id, row.id), eq(orders.sessionId, sessionId), eq(orders.status, "draft")))
      .returning({ id: orders.id });

    if (!updated) {
      return { status: "already_confirmed" };
    }

    return {
      status: "ok",
      order: toOrderView(
        {
          id: row.id,
          status: "confirmed",
          partySize: row.partySize,
          ...pricingCols,
        },
        lines,
      ),
    };
  }).catch(async (error: unknown) => {
    // 事务已经回滚（前面扣的份数也退了）。这里把「份数不够 / 刚售罄」翻成 409 sold_out。
    if (error instanceof StockConflictError && conflictRestaurantId) {
      const first = error.conflicts[0];

      const alternatives = first
        ? await pickAlternatives(db, conflictRestaurantId, first.item_id, stockBusinessDate(now))
        : [];

      return {
        status: "sold_out" as const,
        items: error.conflicts.map((conflict) => ({
          item_id: conflict.item_id,
          name: conflict.name,
          remaining: conflict.remaining,
        })),
        alternatives,
      };
    }

    throw error;
  });
}

export type SubmitOrderResult =
  | { status: "ok"; order: OrderView }
  | { status: "order_not_found" }
  | { status: "already_submitted" }
  | { status: "order_cancelled" }
  | { status: "order_draft" }
  | { status: "restaurant_closed" };

/**
 * 顾客点「提交给厨房」：confirmed → submitted。
 * 手动提交时 submitted_at = now；窗外 confirmed 先懒提升再返回已 submitted（200）。
 * 本来就是 submitted → 409 already_submitted。
 */
export async function submitOrder(
  db: Db,
  sessionId: string,
  orderId: string,
  now: Date = new Date(),
  options: { restaurantOpen?: boolean } = {},
): Promise<SubmitOrderResult> {
  if (!UUID_PATTERN.test(orderId)) {
    return { status: "order_not_found" };
  }

  if (options.restaurantOpen === false) {
    return { status: "restaurant_closed" };
  }

  return db.transaction(async (tx) => {
    await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .for("no key update");

    const promoted = await promoteExpiredConfirmed(
      tx as unknown as Db,
      { sessionId, orderId },
      now,
    );

    const [row] = await tx
      .select({
        id: orders.id,
        sessionId: orders.sessionId,
        status: orders.status,
        partySize: orders.partySize,
        totalCents: orders.totalCents,
        ...PRICING_COLUMNS,
        confirmedAt: orders.confirmedAt,
        submittedAt: orders.submittedAt,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .for("update")
      .limit(1);

    if (!row || row.sessionId !== sessionId) {
      return { status: "order_not_found" };
    }

    if (row.status === "draft") {
      return { status: "order_draft" };
    }

    if (row.status === "cancelled") {
      return { status: "order_cancelled" };
    }

    if (row.status === "submitted") {
      if (promoted.includes(row.id)) {
        const lines = await loadOrderLines(tx as unknown as Db, row.id);
        return { status: "ok", order: toOrderView(row, lines, now) };
      }

      return { status: "already_submitted" };
    }

    if (isKitchenStatus(row.status)) {
      return { status: "already_submitted" };
    }

    if (row.status !== "confirmed") {
      return { status: "order_not_found" };
    }

    const submittedAt = now;
    const [updated] = await tx
      .update(orders)
      .set({ status: "submitted", submittedAt })
      .where(and(eq(orders.id, row.id), eq(orders.status, "confirmed")))
      .returning({
        id: orders.id,
        status: orders.status,
        partySize: orders.partySize,
        totalCents: orders.totalCents,
        ...PRICING_COLUMNS,
        confirmedAt: orders.confirmedAt,
        submittedAt: orders.submittedAt,
      });

    if (!updated) {
      return { status: "already_submitted" };
    }

    const lines = await loadOrderLines(tx as unknown as Db, updated.id);
    return { status: "ok", order: toOrderView(updated, lines, now) };
  });
}

export type KitchenOrderItem = {
  name: string;
  quantity: number;
  unit_price_cents: number;
  subtotal_cents: number;
  note?: string | null;
  /** C23a：真正有选项时才多带（没有选项的行字段和以前完全一样） */
  line_key?: string;
  variant_id?: string;
  variant_name?: string;
  spice_level?: number;
  spice_label?: string;
  addons?: OrderAddon[];
};

/** C23a：把一行转成厨房看板的行（有选项时才多带选项字段） */
function kitchenLineEntry(line: OrderLineRow): KitchenOrderItem {
  const item: KitchenOrderItem = {
    name: line.name,
    quantity: line.quantity,
    unit_price_cents: line.unitPriceCents,
    subtotal_cents: line.subtotalCents,
  };

  if (line.note) {
    item.note = line.note;
  }

  const variantId = line.variantId ?? null;
  const spiceLevel = line.spiceLevel ?? null;
  const addons = line.addons ?? [];

  if (variantId !== null || spiceLevel !== null || addons.length > 0) {
    if (line.lineKey) {
      item.line_key = line.lineKey;
    }

    if (variantId) {
      item.variant_id = variantId;
    }

    if (line.variantName) {
      item.variant_name = line.variantName;
    }

    if (spiceLevel !== null) {
      item.spice_level = spiceLevel;
      item.spice_label = spiceLabel(spiceLevel);
    }

    if (addons.length > 0) {
      item.addons = addons;
    }
  }

  return item;
}

export type KitchenOrderRow = {
  id: string;
  status: KitchenOrderStatus | "confirmed";
  submitted_at: string | null;
  total_cents: number;
  party_size: number;
  session_id: string;
  restaurant_id: string;
  order_id_tail: string;
  table_label: string | null;
  items: KitchenOrderItem[];
  /** C24c：店员接单时间（null = 待店员确认） */
  accepted_at?: string | null;
};

/** 厨房列表：先懒提升再返回已交厨房各进度态（含桌号与行项目） */
export async function listKitchenOrders(
  db: Db,
  options: { restaurantId?: string; includePendingStaff?: boolean } = {},
  now: Date = new Date(),
): Promise<KitchenOrderRow[]> {
  await promoteExpiredConfirmed(
    db,
    options.restaurantId ? { restaurantId: options.restaurantId } : {},
    now,
  );

  // C24 复审：后台默认视图也要看到「待确认」（窗内 confirmed）的单，店员才能及时接单
  const filters = [
    inArray(
      orders.status,
      options.includePendingStaff ? [...KITCHEN_STATUSES, "confirmed" as const] : [...KITCHEN_STATUSES],
    ),
  ];

  if (options.restaurantId) {
    filters.push(eq(orders.restaurantId, options.restaurantId));
  }

  const rows = await db
    .select({
      id: orders.id,
      status: orders.status,
      submittedAt: orders.submittedAt,
      totalCents: orders.totalCents,
      ...PRICING_COLUMNS,
      partySize: orders.partySize,
      sessionId: orders.sessionId,
      restaurantId: orders.restaurantId,
      tableLabel: tables.label,
      acceptedAt: orders.acceptedAt,
    })
    .from(orders)
    .leftJoin(tables, eq(tables.id, orders.tableId))
    .where(and(...filters))
    .orderBy(desc(orders.submittedAt), desc(orders.createdAt));

  if (rows.length === 0) {
    return [];
  }

  const orderIds = rows.map((row) => row.id);
  const lines = await db
    .select({
      orderId: orderItems.orderId,
      menuItemId: orderItems.menuItemId,
      name: orderItems.name,
      quantity: orderItems.quantity,
      unitPriceCents: orderItems.unitPriceCents,
      subtotalCents: orderItems.subtotalCents,
      note: orderItems.note,
      lineKey: orderItems.lineKey,
      variantId: orderItems.variantId,
      variantName: orderItems.variantName,
      spiceLevel: orderItems.spiceLevel,
      addons: orderItems.addons,
    })
    .from(orderItems)
    .where(inArray(orderItems.orderId, orderIds))
    .orderBy(asc(orderItems.sortOrder), asc(orderItems.id));

  const itemsByOrder = new Map<string, KitchenOrderItem[]>();
  for (const line of lines) {
    const list = itemsByOrder.get(line.orderId) ?? [];
    list.push(kitchenLineEntry(line));
    itemsByOrder.set(line.orderId, list);
  }

  return rows.map((row) => {
    const status: KitchenOrderRow["status"] = row.status === "confirmed" || isKitchenStatus(row.status) ? row.status : "submitted";
    return {
      id: row.id,
      status,
      submitted_at: row.submittedAt ? row.submittedAt.toISOString() : null,
      total_cents: row.totalCents,
      party_size: row.partySize,
      session_id: row.sessionId,
      restaurant_id: row.restaurantId,
      order_id_tail: row.id.slice(-6),
      table_label: row.tableLabel ?? null,
      items: itemsByOrder.get(row.id) ?? [],
      accepted_at: row.acceptedAt ? row.acceptedAt.toISOString() : null,
    };
  });
}

export type AdvanceOrderProgressResult =
  | { status: "ok"; order: KitchenOrderRow }
  | { status: "order_not_found" }
  | { status: "invalid_transition" }
  | { status: "not_accepted" };

/**
 * Admin 推进厨房进度：只允许顺推一级。
 * body 目标 status 必须等于 current 的 next，否则 409。
 */
export async function advanceOrderProgress(
  db: Db,
  orderId: string,
  targetStatus: "preparing" | "ready" | "served",
): Promise<AdvanceOrderProgressResult> {
  if (!UUID_PATTERN.test(orderId)) {
    return { status: "order_not_found" };
  }

  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        id: orders.id,
        status: orders.status,
        submittedAt: orders.submittedAt,
        totalCents: orders.totalCents,
        ...PRICING_COLUMNS,
        partySize: orders.partySize,
        sessionId: orders.sessionId,
        restaurantId: orders.restaurantId,
        tableId: orders.tableId,
        acceptedAt: orders.acceptedAt,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .for("update")
      .limit(1);

    if (!row || !isKitchenStatus(row.status)) {
      return { status: "order_not_found" };
    }

    // C24c：店员必须先点「接单」才能从 submitted 往下推
    if (row.status === "submitted" && targetStatus === "preparing" && !row.acceptedAt) {
      return { status: "not_accepted" };
    }

    const expected = nextKitchenStatus(row.status);

    if (expected !== targetStatus) {
      return { status: "invalid_transition" };
    }

    const [updated] = await tx
      .update(orders)
      .set({ status: targetStatus })
      .where(and(eq(orders.id, orderId), eq(orders.status, row.status)))
      .returning({
        id: orders.id,
        status: orders.status,
        submittedAt: orders.submittedAt,
        totalCents: orders.totalCents,
        ...PRICING_COLUMNS,
        partySize: orders.partySize,
        sessionId: orders.sessionId,
        restaurantId: orders.restaurantId,
        tableId: orders.tableId,
      });

    if (!updated || !isKitchenStatus(updated.status)) {
      return { status: "invalid_transition" };
    }

    // C23c / C24 复审：整单推到 ready（可取餐）或 served 时，把每道菜也标成已出餐，和逐道推进保持一致
    if (targetStatus === "ready" || targetStatus === "served") {
      await tx
        .update(orderItems)
        .set({ kitchenStatus: "done", kitchenUpdatedAt: new Date() })
        .where(eq(orderItems.orderId, orderId));
    }

    const [tableRow] = updated.tableId
      ? await tx
          .select({ label: tables.label })
          .from(tables)
          .where(eq(tables.id, updated.tableId))
          .limit(1)
      : [undefined];

    const lines = await loadOrderLines(tx as unknown as Db, updated.id);
    const items: KitchenOrderItem[] = lines.map(kitchenLineEntry);

    return {
      status: "ok" as const,
      order: {
        id: updated.id,
        status: updated.status,
        submitted_at: updated.submittedAt ? updated.submittedAt.toISOString() : null,
        total_cents: updated.totalCents,
        party_size: updated.partySize,
        session_id: updated.sessionId,
        restaurant_id: updated.restaurantId,
        order_id_tail: updated.id.slice(-6),
        table_label: tableRow?.label ?? null,
        items,
        accepted_at: row.acceptedAt ? row.acceptedAt.toISOString() : null,
      },
    };
  });
}

export type AcceptOrderResult =
  | { status: "ok"; order_id: string; accepted_at: string }
  | { status: "order_not_found" }
  | { status: "already_accepted" }
  | { status: "order_draft" }
  | { status: "order_cancelled" }
  | { status: "order_locked" };

/**
 * C24c/C24d：店员点「接单」（后台手动操作，不给 AI 工具、不给外部接口）。
 * - 窗内 `confirmed` → 立刻变 `submitted` 并写 accepted_at（店员接了顾客就不能再改，和自动送厨房一样）；
 * - `submitted` 且没接过 → 写 accepted_at；
 * - 已接过 → already_accepted；草稿 → order_draft；已取消 → order_cancelled；已在做 / 已上菜 → order_locked。
 * 行锁 + 条件更新，两人同时点只有一个成功。
 */
export async function acceptOrder(
  db: Db,
  orderId: string,
  restaurantId: string,
  now: Date = new Date(),
): Promise<AcceptOrderResult> {
  if (!UUID_PATTERN.test(orderId)) {
    return { status: "order_not_found" };
  }

  await promoteExpiredConfirmed(db, { orderId }, now);

  return db.transaction(async (tx): Promise<AcceptOrderResult> => {
    const [row] = await tx
      .select({ id: orders.id, status: orders.status, acceptedAt: orders.acceptedAt })
      .from(orders)
      // 只认本店的单：别家的单当作不存在（404）
      .where(and(eq(orders.id, orderId), eq(orders.restaurantId, restaurantId)))
      .for("update")
      .limit(1);

    if (!row) return { status: "order_not_found" };
    if (row.acceptedAt) return { status: "already_accepted" };
    if (row.status === "draft") return { status: "order_draft" };
    if (row.status === "cancelled") return { status: "order_cancelled" };
    if (row.status !== "confirmed" && row.status !== "submitted") return { status: "order_locked" };

    const [updated] = await tx
      .update(orders)
      .set(
        row.status === "confirmed"
          ? { status: "submitted", submittedAt: now, acceptedAt: now }
          : { acceptedAt: now },
      )
      .where(and(eq(orders.id, orderId), eq(orders.status, row.status), isNull(orders.acceptedAt)))
      .returning({ id: orders.id });

    if (!updated) return { status: "already_accepted" };
    return { status: "ok", order_id: updated.id, accepted_at: now.toISOString() };
  });
}

export type StaffCancelResult =
  | { status: "ok"; order_id: string; cancelled_at: string }
  | { status: "order_not_found" }
  | { status: "order_draft" }
  | { status: "order_cancelled" }
  | { status: "order_locked" };

/**
 * C24d：店员手动取消（必须带原因，后台二次确认后才发请求）。
 * 只能取消还没到 ready / served 的单；按 C23b 规则退份数（复用 releaseStockForOrder）。
 */
export async function cancelOrderByStaff(
  db: Db,
  orderId: string,
  restaurantId: string,
  reason: string,
  now: Date = new Date(),
): Promise<StaffCancelResult> {
  if (!UUID_PATTERN.test(orderId)) {
    return { status: "order_not_found" };
  }

  const cleanReason = (normalizeNote(reason) ?? "").slice(0, 100);

  return db.transaction(async (tx): Promise<StaffCancelResult> => {
    const [row] = await tx
      .select({
        id: orders.id,
        restaurantId: orders.restaurantId,
        status: orders.status,
        stockDate: orders.stockDate,
      })
      .from(orders)
      // 只认本店的单：别家的单当作不存在（404）
      .where(and(eq(orders.id, orderId), eq(orders.restaurantId, restaurantId)))
      .for("update")
      .limit(1);

    if (!row) return { status: "order_not_found" };
    // 草稿还是顾客自己的购物车，店员不能取消
    if (row.status === "draft") return { status: "order_draft" };
    if (row.status === "cancelled") return { status: "order_cancelled" };
    if (row.status === "ready" || row.status === "served") return { status: "order_locked" };

    const lines = await loadOrderLines(tx as unknown as Db, row.id);

    // 确认过的单按当初那一天退回份数
    if (row.stockDate && lines.length > 0) {
      await releaseStockForOrder(
        tx as unknown as Db,
        row.restaurantId,
        lines.map((line) => ({ itemId: line.menuItemId, quantity: line.quantity })),
        row.stockDate,
        now,
      );
    }

    const [updated] = await tx
      .update(orders)
      .set({
        status: "cancelled",
        cancelledAt: now,
        cancelledBy: "staff",
        staffCancelReason: cleanReason === "" ? null : cleanReason,
      })
      .where(and(eq(orders.id, row.id), eq(orders.status, row.status)))
      .returning({ id: orders.id });

    if (!updated) return { status: "order_locked" };
    return { status: "ok", order_id: updated.id, cancelled_at: now.toISOString() };
  });
}

export const ADMIN_ORDER_STAGE_FILTERS = [
  "all",
  "pending_staff",
  "accepted",
  "preparing",
  "served",
  "cancelled",
] as const;
export type AdminOrderStageFilter = (typeof ADMIN_ORDER_STAGE_FILTERS)[number];

export type AdminOrderRow = Omit<KitchenOrderRow, "status"> & {
  status: OrderView["status"];
  stage: CustomerOrderStage;
  stage_label: string;
  accepted_at: string | null;
  cancelled_by: "customer" | "staff" | null;
  staff_cancel_reason: string | null;
  items_subtotal_cents: number;
  service_fee_cents: number;
  tax_cents: number;
};

/** 把用户输入的搜索词转成 LIKE 前缀（转义 % _ \） */
function likeEscape(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * C24d：后台订单列表（筛选 / 搜索 / 分页），按创建时间倒序。不含草稿。
 * q：桌号前缀，或单号前缀 / 末尾（后台显示的是末 6 位）。
 */
export async function listAdminOrders(
  db: Db,
  options: {
    status?: AdminOrderStageFilter;
    q?: string;
    page?: number;
    pageSize?: number;
    restaurantId?: string;
  },
  now: Date = new Date(),
): Promise<{ orders: AdminOrderRow[]; total: number; page: number; pageSize: number }> {
  await promoteExpiredConfirmed(db, options.restaurantId ? { restaurantId: options.restaurantId } : {}, now);

  const page = Math.max(1, Math.floor(options.page ?? 1));
  const pageSize = Math.min(50, Math.max(1, Math.floor(options.pageSize ?? 20)));
  const filters: SQL[] = [ne(orders.status, "draft")];

  if (options.restaurantId) filters.push(eq(orders.restaurantId, options.restaurantId));

  switch (options.status ?? "all") {
    case "pending_staff":
      filters.push(
        or(
          eq(orders.status, "confirmed"),
          and(eq(orders.status, "submitted"), isNull(orders.acceptedAt)),
        ) as SQL,
      );
      break;
    case "accepted":
      filters.push(and(eq(orders.status, "submitted"), isNotNull(orders.acceptedAt)) as SQL);
      break;
    case "preparing":
      filters.push(eq(orders.status, "preparing"));
      break;
    case "served":
      filters.push(inArray(orders.status, ["ready", "served"]));
      break;
    case "cancelled":
      filters.push(eq(orders.status, "cancelled"));
      break;
    default:
      break;
  }

  const q = (options.q ?? "").trim().toLowerCase();
  if (q) {
    const pattern = likeEscape(q);
    filters.push(
      or(
        sql`lower(${tables.label}) like ${`${pattern}%`}`,
        sql`${orders.id}::text like ${`${pattern}%`}`,
        sql`${orders.id}::text like ${`%${pattern}`}`,
      ) as SQL,
    );
  }

  const where = and(...filters);
  const [countRow] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(orders)
    .leftJoin(tables, eq(tables.id, orders.tableId))
    .where(where);

  const rows = await db
    .select({
      id: orders.id,
      status: orders.status,
      submittedAt: orders.submittedAt,
      totalCents: orders.totalCents,
      itemsSubtotalCents: orders.itemsSubtotalCents,
      taxCents: orders.taxCents,
      serviceFeeCents: orders.serviceFeeCents,
      partySize: orders.partySize,
      sessionId: orders.sessionId,
      restaurantId: orders.restaurantId,
      tableLabel: tables.label,
      acceptedAt: orders.acceptedAt,
      cancelledBy: orders.cancelledBy,
      staffCancelReason: orders.staffCancelReason,
    })
    .from(orders)
    .leftJoin(tables, eq(tables.id, orders.tableId))
    .where(where)
    .orderBy(desc(orders.createdAt), desc(orders.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  const itemsByOrder = new Map<string, KitchenOrderItem[]>();
  for (const row of rows) {
    itemsByOrder.set(row.id, (await loadOrderLines(db, row.id)).map(kitchenLineEntry));
  }

  return {
    total: countRow?.total ?? 0,
    page,
    pageSize,
    orders: rows.map((row) => ({
      id: row.id,
      status: row.status,
      submitted_at: row.submittedAt ? row.submittedAt.toISOString() : null,
      total_cents: row.totalCents,
      party_size: row.partySize,
      session_id: row.sessionId,
      restaurant_id: row.restaurantId,
      order_id_tail: row.id.slice(-6),
      table_label: row.tableLabel ?? null,
      items: itemsByOrder.get(row.id) ?? [],
      stage: customerOrderStage(row) ?? "pending_staff",
      stage_label: customerStageLabel(row) ?? CUSTOMER_STAGE_LABEL_ZH.pending_staff,
      accepted_at: row.acceptedAt ? row.acceptedAt.toISOString() : null,
      cancelled_by: row.cancelledBy === "staff" || row.cancelledBy === "customer" ? row.cancelledBy : null,
      staff_cancel_reason: row.staffCancelReason ?? null,
      items_subtotal_cents: row.itemsSubtotalCents ?? row.totalCents,
      service_fee_cents: row.serviceFeeCents,
      tax_cents: row.taxCents,
    })),
  };
}

/** C24a：顾客页购物车下单的结果（HTTP 层再翻成状态码） */
export type CartDraftResult =
  | { status: "ok"; order: OrderView }
  | { status: "order_locked" }
  | { status: "invalid_request"; details?: unknown }
  | { status: "item_unavailable"; item_ids?: string[]; details?: unknown }
  | { status: "sold_out"; details?: unknown }
  | { status: "not_enough_left"; details?: unknown };

/** C24a：购物车每一行（**没有价格字段**；路由层 additionalProperties: false 挡住多余字段） */
export type CartLineArg = DraftLineArg;

/**
 * C24a：顾客页「去下单」—— 用购物车**建草稿或整单替换草稿**，不是正式单。
 *
 * - 复用 `createDraftOrder` / `updateDraftOrder`（同一套校验与 `evaluateLineItems` 算价），金额只由服务器算；
 * - 只能替换 **draft**：本桌已有已确认（含窗内）单 → `order_locked`（让顾客去聊天里改或找服务员）；
 * - 顾客还得在草稿卡上点「确认下单」才算数。
 */
export async function replaceDraftFromCart(
  db: Db,
  context: ToolContext,
  args: { items: CartLineArg[]; party_size?: number },
  now: Date = new Date(),
): Promise<CartDraftResult> {
  await promoteExpiredConfirmed(db, { sessionId: context.sessionId }, now);

  const [existing] = await db
    .select({ id: orders.id, status: orders.status, partySize: orders.partySize })
    .from(orders)
    .where(
      and(eq(orders.sessionId, context.sessionId), inArray(orders.status, ["draft", "confirmed"])),
    )
    .orderBy(asc(orders.createdAt))
    .limit(2);

  const [confirmedRow] = await db
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.sessionId, context.sessionId), eq(orders.status, "confirmed")))
    .limit(1);

  // 已确认（窗内也算）的单不许被购物车覆盖：改单要走聊天（会退回草稿重新确认）或找服务员
  if (confirmedRow && existing?.status !== "draft") {
    return { status: "order_locked" };
  }

  const hasDraft = existing?.status === "draft";
  const outcome = hasDraft
    ? await updateDraftOrder(db, context, { items: args.items }, now)
    : await createDraftOrder(
        db,
        context,
        { party_size: args.party_size ?? 1, items: args.items },
        now,
      );

  if (outcome.kind === "ok") {
    let view = outcome.data as OrderView;

    // 已有草稿时顺手更新人数（人数不影响金额）
    if (hasDraft && args.party_size !== undefined && existing && args.party_size !== existing.partySize) {
      await db.update(orders).set({ partySize: args.party_size }).where(eq(orders.id, view.id));
      const reloaded = await loadDraftOrder(db, context.sessionId);
      if (reloaded) {
        view = reloaded;
      }
    }

    return { status: "ok", order: stripToolOnlyFields(view) };
  }

  const code = "errorCode" in outcome ? outcome.errorCode : undefined;
  const details = "details" in outcome ? outcome.details : undefined;

  if (outcome.kind === "bad_args" || code === "spice_not_allowed") {
    return { status: "invalid_request", details };
  }

  if (code === "sold_out") {
    return { status: "sold_out", details };
  }

  if (code === "not_enough_left") {
    return { status: "not_enough_left", details };
  }

  if (code === "order_locked" || code === "confirm_pending" || code === "draft_exists") {
    return { status: "order_locked" };
  }

  // item_not_found / option_not_found / item_not_available_now（C24b）都算「现在点不了」
  return { status: "item_unavailable", details };
}

/** updateDraftOrder 在「窗内已确认单退回草稿」时会多带字段；购物车接口只回订单视图 */
function stripToolOnlyFields(view: OrderView): OrderView {
  const { reconfirm_required: _r, previous_total_cents: _p, ...rest } = view as OrderView & {
    reconfirm_required?: unknown;
    previous_total_cents?: unknown;
  };
  return rest as OrderView;
}
