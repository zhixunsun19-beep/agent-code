/**
 * 商场内步行时间（不接地图）。
 * 同层固定分钟；每跨一层再加；同一家店为 0。
 */

import {
  DEFAULT_MALL_WALKING_CONFIG,
  type MallWalkingConfig,
} from "@agent-code/db";

export type { MallWalkingConfig };
export { DEFAULT_MALL_WALKING_CONFIG };

/** 规范化配置；缺字段回落到默认 */
export function normalizeWalkingConfig(
  raw: MallWalkingConfig | Record<string, unknown> | null | undefined,
): MallWalkingConfig {
  const same =
    raw && typeof (raw as MallWalkingConfig).same_floor_minutes === "number"
      ? (raw as MallWalkingConfig).same_floor_minutes
      : DEFAULT_MALL_WALKING_CONFIG.same_floor_minutes;
  const per =
    raw && typeof (raw as MallWalkingConfig).per_floor_minutes === "number"
      ? (raw as MallWalkingConfig).per_floor_minutes
      : DEFAULT_MALL_WALKING_CONFIG.per_floor_minutes;
  return {
    same_floor_minutes: Math.max(0, same),
    per_floor_minutes: Math.max(0, per),
  };
}

/**
 * 计算两家店之间的步行分钟数。
 * @param sameMerchant 是否同一家店（同一商家 id）→ 0
 */
export function walkingMinutesBetween(
  fromFloor: number,
  toFloor: number,
  config: MallWalkingConfig | null | undefined,
  options?: { sameMerchant?: boolean },
): number {
  if (options?.sameMerchant) {
    return 0;
  }
  const cfg = normalizeWalkingConfig(config);
  const floors = Math.abs(fromFloor - toFloor);
  return cfg.same_floor_minutes + floors * cfg.per_floor_minutes;
}
