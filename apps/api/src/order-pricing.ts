/**
 * C24d：**唯一**的算钱函数。税率 / 服务费率只从 restaurants 那一行读（后台「店铺」一处配置），
 * 代码里别处不许写死费率。金额全部是整数分，费率单位是万分之一（600 = 6%）。
 *
 * 规则：服务费 = 菜品小计 × 服务费率；税 = (菜品小计 + 服务费) × 税率；都四舍五入到分；合计 = 三项之和。
 */
import { restaurants, type Db } from "@agent-code/db";
import { eq } from "drizzle-orm";

export type OrderPricing = {
  items_subtotal_cents: number;
  service_fee_cents: number;
  tax_cents: number;
  total_cents: number;
};

export type RateConfig = { taxRateBp: number; serviceFeeBp: number };

export const ZERO_RATES: RateConfig = { taxRateBp: 0, serviceFeeBp: 0 };

/** 整数运算：先乘后除，再四舍五入到分 */
function applyBp(amountCents: number, bp: number): number {
  return Math.round((amountCents * bp) / 10000);
}

export function priceOrder(input: { lineSubtotals: number[]; taxRateBp: number; serviceFeeBp: number }): OrderPricing {
  const itemsSubtotal = input.lineSubtotals.reduce((sum, value) => sum + value, 0);
  const serviceFee = applyBp(itemsSubtotal, input.serviceFeeBp);
  const tax = applyBp(itemsSubtotal + serviceFee, input.taxRateBp);
  return {
    items_subtotal_cents: itemsSubtotal,
    service_fee_cents: serviceFee,
    tax_cents: tax,
    total_cents: itemsSubtotal + serviceFee + tax,
  };
}

/** 读店铺当前费率（查不到按 0） */
export async function loadRestaurantRates(db: Db, restaurantId: string): Promise<RateConfig> {
  const [row] = await db
    .select({ taxRateBp: restaurants.taxRateBp, serviceFeeBp: restaurants.serviceFeeBp })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);
  return row ? { taxRateBp: row.taxRateBp, serviceFeeBp: row.serviceFeeBp } : ZERO_RATES;
}

/** 订单表上要写的那几列 */
export function pricingColumns(pricing: OrderPricing, rates: RateConfig) {
  return {
    totalCents: pricing.total_cents,
    itemsSubtotalCents: pricing.items_subtotal_cents,
    taxCents: pricing.tax_cents,
    serviceFeeCents: pricing.service_fee_cents,
    taxRateBp: rates.taxRateBp,
    serviceFeeBp: rates.serviceFeeBp,
  };
}
