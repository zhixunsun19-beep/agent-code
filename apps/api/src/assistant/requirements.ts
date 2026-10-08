/**
 * 约会需求结构化条件（C21b）。模型输出经 schema 校验；缺关键项反问。
 */

import { beijingYmd } from "../beijing-time";

export type DateOrder = "eat_then_watch" | "watch_then_eat";

export type DateRequirements = {
  date: string; // YYYY-MM-DD UTC+8
  party_size: number;
  budget_yuan: number;
  no_spicy?: boolean;
  vegetarian?: boolean;
  film_keyword?: string | null;
  /** 最晚开场 HH:mm（UTC+8），如 20:00 */
  latest_show_start?: string | null;
  /** 最早开场 HH:mm */
  earliest_show_start?: string | null;
  order: DateOrder;
  /** 吃饭默认分钟数 */
  dinner_minutes: number;
};

export type RequirementsParseResult =
  | { ok: true; requirements: DateRequirements }
  | { ok: false; ask: string };

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function defaultDinnerMinutes(): number {
  return 75;
}

/** 把模型 JSON / 部分字段收成校验后的需求；缺人数等关键项则反问 */
export function parseDateRequirements(
  raw: unknown,
  now: Date = new Date(),
): RequirementsParseResult {
  const obj =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  let date = typeof obj.date === "string" ? obj.date.trim() : "";
  if (!date || date === "今晚" || date === "today" || date === "tonight") {
    date = beijingYmd(now);
  }
  if (!YMD.test(date)) {
    return { ok: false, ask: "请问是哪一天用餐和看电影？（例如今晚，或 2026-10-08）" };
  }

  const partySizeRaw = obj.party_size ?? obj.partySize;
  const party_size =
    typeof partySizeRaw === "number"
      ? partySizeRaw
      : typeof partySizeRaw === "string"
        ? Number(partySizeRaw)
        : NaN;
  if (!Number.isInteger(party_size) || party_size < 1 || party_size > 20) {
    return { ok: false, ask: "请问一共几位用餐和看电影？" };
  }

  const budgetRaw = obj.budget_yuan ?? obj.budgetYuan ?? obj.budget;
  let budget_yuan =
    typeof budgetRaw === "number"
      ? budgetRaw
      : typeof budgetRaw === "string"
        ? Number(String(budgetRaw).replace(/元/g, ""))
        : NaN;
  if (!Number.isFinite(budget_yuan) || budget_yuan <= 0) {
    return { ok: false, ask: "请问大概预算多少元？" };
  }

  const orderRaw = obj.order ?? obj.sequence;
  let order: DateOrder = "eat_then_watch";
  if (orderRaw === "watch_then_eat" || orderRaw === "先看后吃") {
    order = "watch_then_eat";
  } else if (orderRaw === "eat_then_watch" || orderRaw === "先吃后看") {
    order = "eat_then_watch";
  }

  const latest =
    typeof obj.latest_show_start === "string"
      ? obj.latest_show_start
      : typeof obj.latestShowStart === "string"
        ? obj.latestShowStart
        : null;
  const earliest =
    typeof obj.earliest_show_start === "string"
      ? obj.earliest_show_start
      : typeof obj.earliestShowStart === "string"
        ? obj.earliestShowStart
        : null;

  if (latest && !HM.test(latest)) {
    return { ok: false, ask: "最晚开场时间请用 HH:mm（例如 20:00）。" };
  }
  if (earliest && !HM.test(earliest)) {
    return { ok: false, ask: "最早开场时间请用 HH:mm（例如 18:00）。" };
  }

  const dinner_minutes =
    typeof obj.dinner_minutes === "number" && obj.dinner_minutes > 0
      ? Math.floor(obj.dinner_minutes)
      : defaultDinnerMinutes();

  return {
    ok: true,
    requirements: {
      date,
      party_size,
      budget_yuan: Math.round(budget_yuan),
      no_spicy: Boolean(obj.no_spicy ?? obj.noSpicy),
      vegetarian: Boolean(obj.vegetarian),
      film_keyword:
        typeof obj.film_keyword === "string"
          ? obj.film_keyword
          : typeof obj.filmKeyword === "string"
            ? obj.filmKeyword
            : null,
      latest_show_start: latest,
      earliest_show_start: earliest,
      order,
      dinner_minutes,
    },
  };
}

/** 启发式：从中文一句话里抠出常见字段（假模型 / 无模型时的兜底） */
export function heuristicExtractRequirements(
  message: string,
  now: Date = new Date(),
): Record<string, unknown> {
  const out: Record<string, unknown> = { date: "今晚", order: "eat_then_watch" };

  const party = message.match(/(\d+)\s*个?(?:人|位)/) ?? message.match(/和女朋友|和男友|两人|两位/);
  if (party) {
    if (party[1]) out.party_size = Number(party[1]);
    else out.party_size = 2;
  }

  const budget = message.match(/预算\s*(\d+)/) ?? message.match(/(\d+)\s*元/);
  if (budget?.[1]) out.budget_yuan = Number(budget[1]);

  if (/不吃辣|不要辣|忌辣/.test(message)) out.no_spicy = true;
  if (/素食|不吃肉/.test(message)) out.vegetarian = true;
  if (/先看后吃/.test(message)) out.order = "watch_then_eat";
  if (/先吃后看/.test(message)) out.order = "eat_then_watch";

  const latest = message.match(/(\d{1,2})\s*点\s*前(?:开场)?/);
  if (latest?.[1]) {
    let h = Number(latest[1]);
    // 「今晚 / 开场」语境下 1–11 点按晚上理解（8 点前开场 → 20:00）
    if (h >= 1 && h <= 11 && /(今晚|开场|晚上|约会)/.test(message)) {
      h += 12;
    }
    if (h >= 0 && h <= 23) out.latest_show_start = `${String(h).padStart(2, "0")}:00`;
  }

  void now;
  return out;
}
