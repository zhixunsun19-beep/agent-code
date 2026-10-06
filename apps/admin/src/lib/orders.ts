/** 厨房订单列表轮询间隔（毫秒） */
export const ORDERS_POLL_MS = 5000;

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
  status: KitchenOrderStatus;
  submitted_at: string | null;
  total_cents: number;
  party_size: number;
  session_id: string;
  restaurant_id: string;
  order_id_tail: string;
  table_label: string | null;
  items: KitchenOrderItem[];
};

export type StaffRequestRow = {
  id: string;
  table_label: string | null;
  created_at: string;
  type: "call_staff";
  status: "open";
};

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
