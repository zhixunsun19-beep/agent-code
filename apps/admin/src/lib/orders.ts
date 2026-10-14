/** 厨房订单列表轮询间隔（毫秒） */
export const ORDERS_POLL_MS = 5000;

/** C23c：后厨看板轮询间隔（毫秒） */
export const KITCHEN_BOARD_POLL_MS = 5000;

/** sessionStorage 里存管理员口令的键名 */
export const ADMIN_TOKEN_KEY = "agent-code:admin-token";

export type KitchenOrderItem = {
  name: string;
  quantity: number;
  unit_price_cents: number;
  subtotal_cents: number;
  note?: string | null;
};

/** C15b：厨房进度扩展同一 status 字段 */
export type KitchenOrderStatus = "submitted" | "preparing" | "ready" | "served";

export type KitchenOrder = {
  id: string;
  /** C24d：筛选列表里还会出现 confirmed / cancelled */
  status: KitchenOrderStatus | "confirmed" | "cancelled";
  submitted_at: string | null;
  total_cents: number;
  party_size: number;
  session_id: string;
  restaurant_id: string;
  order_id_tail: string;
  table_label: string | null;
  items: KitchenOrderItem[];
  /** C24c：店员接单时间（null = 待店员确认）；老接口没有这个字段时按已接单处理 */
  accepted_at?: string | null;
  /** C24d：筛选列表才有 */
  stage?: string;
  stage_label?: string;
  cancelled_by?: "customer" | "staff" | null;
  staff_cancel_reason?: string | null;
  items_subtotal_cents?: number;
  service_fee_cents?: number;
  tax_cents?: number;
};

/** C24d：后台订单筛选 —— kitchen = 旧视图（不带参数，进行中的厨房单） */
export const ORDER_FILTERS = [
  { key: "kitchen", label: "厨房进行中" },
  { key: "all", label: "全部" },
  { key: "pending_staff", label: "待确认" },
  { key: "accepted", label: "已接单" },
  { key: "preparing", label: "制作中" },
  { key: "served", label: "已上菜" },
  { key: "cancelled", label: "已取消" },
] as const;

export type OrderFilterKey = (typeof ORDER_FILTERS)[number]["key"];

export const ORDERS_PAGE_SIZE = 20;

/** C24d：拼订单列表地址；默认视图（厨房、无搜索、第 1 页）保持旧地址不带参数 */
export function ordersListUrl(filter: OrderFilterKey, q: string, page: number): string {
  const query = q.trim();
  if (filter === "kitchen" && query === "" && page <= 1) {
    return "/api/admin/orders";
  }
  const params = new URLSearchParams();
  params.set("status", filter === "kitchen" ? "all" : filter);
  if (query) params.set("q", query.slice(0, 40));
  params.set("page", String(Math.max(1, page)));
  params.set("pageSize", String(ORDERS_PAGE_SIZE));
  return `/api/admin/orders?${params.toString()}`;
}

export type StaffRequestRow = {
  id: string;
  table_label: string | null;
  created_at: string;
  type: "call_staff";
  status: "open";
};

/** C23c：单道菜的后厨状态（顺推 queued → cooking → done） */
export type KitchenItemStatus = "queued" | "cooking" | "done";

/** C23c：后厨看板里的一行 = 订单里的一道菜（同一行 ×2 份算一道） */
export type KitchenBoardRow = {
  order_item_id: string;
  order_id: string;
  order_id_tail: string;
  table_label: string | null;
  name: string;
  quantity: number;
  variant_name?: string;
  spice_label?: string;
  addons?: Array<{ id: string; name: string; price_cents: number }>;
  note?: string | null;
  kitchen_status: KitchenItemStatus;
  kitchen_label: string;
  submitted_at: string | null;
  kitchen_updated_at: string | null;
  /** C24c：整单是否已被店员接单（false → 按钮不可点） */
  accepted?: boolean;
};

export const KITCHEN_ITEM_LABEL: Record<KitchenItemStatus, string> = {
  queued: "待做",
  cooking: "在做",
  done: "已出餐",
};

/** C23c：把一道菜的规格 / 辣度 / 加料拼成「标准份 · 微辣 · 加豆腐」；没有选项返回 null */
export function kitchenOptionLabel(row: {
  variant_name?: string;
  spice_label?: string;
  addons?: Array<{ name: string }>;
  // 索引签名：否则这三个字段全可选，类型成了 TS 的「weak type」，
  // 传一个三个字段都没有的行（比如只有基础字段的菜）会报 TS2559。
  [key: string]: unknown;
}): string | null {
  const parts: string[] = [];

  if (row.variant_name) {
    parts.push(row.variant_name);
  }

  if (row.spice_label) {
    parts.push(row.spice_label);
  }

  for (const addon of row.addons ?? []) {
    parts.push(addon.name);
  }

  return parts.length > 0 ? parts.join(" · ") : null;
}

/** 和顾客端一致：整元不带小数，有角分保留两位 */
export function formatYuan(cents: number): string {
  const yuan = cents / 100;
  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2);
}

export function formatSubmittedAt(iso: string | null): string {
  if (!iso) {
    return "—";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString();
}

export function readStoredToken(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  const value = window.sessionStorage.getItem(ADMIN_TOKEN_KEY);
  return value && value.length > 0 ? value : null;
}

export function writeStoredToken(token: string): void {
  window.sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
}

export function clearStoredToken(): void {
  window.sessionStorage.removeItem(ADMIN_TOKEN_KEY);
}
