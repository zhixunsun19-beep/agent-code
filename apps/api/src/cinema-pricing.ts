/**
 * 票种与时段定价（C19c）。
 * 每张票价 = 基础票价 → 时段调整 → 票种调整；取整到分、不得小于 0。
 * 全部服务端算；外部传的价格字段一律忽略。
 */

import type { TicketLineItem } from "@agent-code/db";

export type TicketType = "adult" | "student" | "child";

export const TICKET_TYPES: TicketType[] = ["adult", "student", "child"];

export type TicketTypeRule =
  | { mode: "base" }
  | { mode: "discount_percent"; value: number }
  | { mode: "fixed"; value: number };

export type CinemaPricingConfig = {
  /** 早场：开场小时（UTC+8）小于此值 */
  early_bird_before_hour: number;
  early_bird_adjust_cents: number;
  /** 黄金场：[start, end) 小时（UTC+8） */
  golden_start_hour: number;
  golden_end_hour: number;
  golden_adjust_cents: number;
  ticket_types: Record<TicketType, TicketTypeRule>;
};

/** 默认：时段不加价；学生 8 折；儿童固定 25 元。种子可覆盖时段加价。 */
export const DEFAULT_PRICING_CONFIG: CinemaPricingConfig = {
  early_bird_before_hour: 12,
  early_bird_adjust_cents: 0,
  golden_start_hour: 18,
  golden_end_hour: 22,
  golden_adjust_cents: 0,
  ticket_types: {
    adult: { mode: "base" },
    student: { mode: "discount_percent", value: 80 },
    child: { mode: "fixed", value: 2500 },
  },
};

/** 演示种子用的时段加价（早场 -5 元 / 黄金场 +10 元） */
export const DEMO_PRICING_CONFIG: CinemaPricingConfig = {
  ...DEFAULT_PRICING_CONFIG,
  early_bird_adjust_cents: -500,
  golden_adjust_cents: 1000,
  ticket_types: { ...DEFAULT_PRICING_CONFIG.ticket_types },
};

export function parsePricingConfig(raw: unknown): CinemaPricingConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_PRICING_CONFIG, ticket_types: { ...DEFAULT_PRICING_CONFIG.ticket_types } };
  }
  const obj = raw as Record<string, unknown>;
  const base = { ...DEFAULT_PRICING_CONFIG, ticket_types: { ...DEFAULT_PRICING_CONFIG.ticket_types } };
  if (typeof obj.early_bird_before_hour === "number") {
    base.early_bird_before_hour = obj.early_bird_before_hour;
  }
  if (typeof obj.early_bird_adjust_cents === "number") {
    base.early_bird_adjust_cents = obj.early_bird_adjust_cents;
  }
  if (typeof obj.golden_start_hour === "number") {
    base.golden_start_hour = obj.golden_start_hour;
  }
  if (typeof obj.golden_end_hour === "number") {
    base.golden_end_hour = obj.golden_end_hour;
  }
  if (typeof obj.golden_adjust_cents === "number") {
    base.golden_adjust_cents = obj.golden_adjust_cents;
  }
  if (obj.ticket_types && typeof obj.ticket_types === "object") {
    const types = obj.ticket_types as Record<string, unknown>;
    for (const key of TICKET_TYPES) {
      const rule = types[key];
      if (rule && typeof rule === "object" && !Array.isArray(rule)) {
        const r = rule as Record<string, unknown>;
        if (r.mode === "base") {
          base.ticket_types[key] = { mode: "base" };
        } else if (r.mode === "discount_percent" && typeof r.value === "number") {
          base.ticket_types[key] = { mode: "discount_percent", value: r.value };
        } else if (r.mode === "fixed" && typeof r.value === "number") {
          base.ticket_types[key] = { mode: "fixed", value: r.value };
        }
      }
    }
  }
  return base;
}

/** 北京时间开场小时 0–23 */
export function beijingHourOf(startsAt: Date): number {
  const shifted = new Date(startsAt.getTime() + 8 * 60 * 60 * 1000);
  return shifted.getUTCHours();
}

export type SlotKind = "early" | "golden" | "normal";

export function resolveSlotKind(
  startsAt: Date,
  config: CinemaPricingConfig = DEFAULT_PRICING_CONFIG,
): SlotKind {
  const hour = beijingHourOf(startsAt);
  if (hour < config.early_bird_before_hour) {
    return "early";
  }
  if (hour >= config.golden_start_hour && hour < config.golden_end_hour) {
    return "golden";
  }
  return "normal";
}

function clampCents(value: number): number {
  return Math.max(0, Math.round(value));
}

/**
 * 单张票价：基础 → 时段 → 票种。
 */
export function computeTicketUnitPriceCents(
  basePriceCents: number,
  ticketType: TicketType,
  startsAt: Date,
  config: CinemaPricingConfig = DEFAULT_PRICING_CONFIG,
): number {
  const slot = resolveSlotKind(startsAt, config);
  let price = basePriceCents;
  if (slot === "early") {
    price += config.early_bird_adjust_cents;
  } else if (slot === "golden") {
    price += config.golden_adjust_cents;
  }

  const rule = config.ticket_types[ticketType] ?? { mode: "base" as const };
  if (rule.mode === "discount_percent") {
    price = (price * rule.value) / 100;
  } else if (rule.mode === "fixed") {
    price = rule.value;
  }

  return clampCents(price);
}

export function isTicketType(value: unknown): value is TicketType {
  return typeof value === "string" && (TICKET_TYPES as string[]).includes(value);
}

/** 学生/儿童提示文案 */
export function ticketTypeIdNote(ticketType: TicketType): string | null {
  if (ticketType === "student" || ticketType === "child") {
    return "入场请出示证件";
  }
  return null;
}

export function buildLineItems(
  seats: string[],
  ticketTypes: TicketType[],
  basePriceCents: number,
  startsAt: Date,
  config: CinemaPricingConfig,
): TicketLineItem[] {
  return seats.map((seat, index) => {
    const ticketType = ticketTypes[index] ?? "adult";
    return {
      seat,
      ticket_type: ticketType,
      unit_price_cents: computeTicketUnitPriceCents(basePriceCents, ticketType, startsAt, config),
    };
  });
}

export function sumLineItems(items: TicketLineItem[]): number {
  return items.reduce((sum, item) => sum + item.unit_price_cents, 0);
}

/** list_showtimes 展示各票种价格 */
export function pricesByTicketType(
  basePriceCents: number,
  startsAt: Date,
  config: CinemaPricingConfig,
): Record<TicketType, number> {
  return {
    adult: computeTicketUnitPriceCents(basePriceCents, "adult", startsAt, config),
    student: computeTicketUnitPriceCents(basePriceCents, "student", startsAt, config),
    child: computeTicketUnitPriceCents(basePriceCents, "child", startsAt, config),
  };
}
