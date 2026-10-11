/**
 * 约会需求结构化条件（C21b / C21f）。模型输出经 schema 校验；缺关键项反问。
 * C21f：相对日期由代码换算；人数可常识推断 / 默认 2；同对话合并条件。
 */

import {
  addBeijingDays,
  beijingWeekdayLabel,
  beijingYmd,
  parseYmd,
} from "../beijing-time";

export type DateOrder = "eat_then_watch" | "watch_then_eat";

/** 要做的事：只吃饭 / 只看电影 / 都要（C21g） */
export type DateActivities = "eat_only" | "watch_only" | "both";

export type DateRequirements = {
  date: string; // YYYY-MM-DD UTC+8
  party_size: number;
  budget_yuan: number;
  no_spicy?: boolean;
  vegetarian?: boolean;
  no_cilantro?: boolean;
  film_keyword?: string | null;
  /** 最晚开场 HH:mm（UTC+8），如 20:00 */
  latest_show_start?: string | null;
  /** 最早开场 HH:mm */
  earliest_show_start?: string | null;
  order: DateOrder;
  /** 吃饭默认分钟数 */
  dinner_minutes: number;
  /** 只吃饭 / 只看电影 / 都要；说不清时默认 both */
  activities: DateActivities;
  /** 用户说了「今晚/晚上/明晚」：吃饭和开场都不早于 EVENING_START_HM（北京时间） */
  evening?: boolean;
  /**
   * 只在本轮排程里用、不存库：「还有别的吗」时上一轮已经给过的方案编号，
   * 排程时把这些排到最后，优先给新的组合。
   */
  avoid_option_ids?: string[];
};

/** 「晚上」从几点算起（北京时间） */
export const EVENING_START_HM = "17:00";

/** 明说白天（中午/下午/上午）时取消「晚上」 */
export function mentionsDaytime(message: string): boolean {
  return /中午|下午|上午|白天|午饭|午餐/.test(message);
}

/** 用户这句话是不是在说晚上（今晚/晚上/明晚/晚饭） */
export function mentionsEvening(message: string): boolean {
  return /今晚|今天晚上|明晚|明天晚上|晚上|晚饭|晚餐|夜场/.test(message);
}

export type RequirementsParseResult =
  | { ok: true; requirements: DateRequirements }
  | { ok: false; ask: string };

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;

const COUPLE_PARTY =
  /和女朋友|和男朋友|和女友|和男友|和对象|和老婆|和老公|跟女朋友|跟男朋友|两人|两位|双人/;

export function defaultDinnerMinutes(): number {
  return 75;
}

/** 把「今晚 / 明天 / 周六」等相对说法换成 YYYY-MM-DD（UTC+8） */
export function resolveRelativeDatePhrase(
  phrase: string,
  now: Date = new Date(),
): string | null {
  const raw = phrase.trim();
  if (!raw) return null;
  if (YMD.test(raw)) return raw;
  if (raw === "今晚" || raw === "今天" || raw === "today" || raw === "tonight") {
    return beijingYmd(now);
  }
  if (raw === "明天" || raw === "明晚" || raw === "tomorrow") {
    return addBeijingDays(beijingYmd(now), 1);
  }
  if (raw === "后天") {
    return addBeijingDays(beijingYmd(now), 2);
  }

  const weekdayMap: Record<string, number> = {
    周日: 0,
    星期日: 0,
    周天: 0,
    周一: 1,
    星期一: 1,
    周二: 2,
    星期二: 2,
    周三: 3,
    星期三: 3,
    周四: 4,
    星期四: 4,
    周五: 5,
    星期五: 5,
    周六: 6,
    星期六: 6,
  };
  const target = weekdayMap[raw];
  if (target === undefined) return null;

  const today = beijingYmd(now);
  const todayLabel = beijingWeekdayLabel(today);
  const todayDow = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"].indexOf(
    todayLabel,
  );
  if (todayDow < 0) return null;
  let delta = (target - todayDow + 7) % 7;
  if (delta === 0) delta = 7; // 「周六」若今天已是周六，指下周六
  return addBeijingDays(today, delta);
}

/** 从用户话里推断人数；推不出返回 null（由上层决定默认 2） */
export function inferPartySize(message: string): number | null {
  const numbered = message.match(/(\d+)\s*个?(?:人|位)/);
  if (numbered?.[1]) {
    const n = Number(numbered[1]);
    if (Number.isInteger(n) && n >= 1 && n <= 20) return n;
  }
  const three = message.match(/我们三个|咱们三个|三个人|三位/);
  if (three) return 3;
  const four = message.match(/我们四个|四个人|四位/);
  if (four) return 4;
  if (COUPLE_PARTY.test(message)) return 2;
  return null;
}

const EAT_ONLY =
  /就吃饭就行|只吃饭|吃个饭|就吃个饭|只用餐|只订餐|只要吃饭|吃饭就行|就吃饭/;
const WATCH_ONLY = /只看电影|看个电影|就看电影|只要电影|只看个电影|就看个电影/;

/**
 * 从用户话推断要做的事。
 * 「就吃饭就行」「只吃饭」「吃个饭」→ 只吃饭；
 * 「看个电影」「只看电影」→ 只看电影；
 * 两样都提到或说「约会」→ 都要；说不清时默认都要。
 */
export function inferActivities(message: string): DateActivities {
  if (EAT_ONLY.test(message)) return "eat_only";
  if (WATCH_ONLY.test(message)) return "watch_only";
  const mentionsEat = /吃饭|用餐|订位|餐厅|聚餐|吃个|吃顿/.test(message);
  const mentionsWatch = /电影|影院|场次|开场|看片/.test(message);
  if (/约会/.test(message) || (mentionsEat && mentionsWatch)) return "both";
  if (mentionsEat && !mentionsWatch) return "eat_only";
  if (mentionsWatch && !mentionsEat) return "watch_only";
  return "both";
}

function parseActivitiesRaw(raw: unknown): DateActivities | null {
  if (raw === "eat_only" || raw === "只吃饭" || raw === "eat-only") return "eat_only";
  if (raw === "watch_only" || raw === "只看电影" || raw === "watch-only") {
    return "watch_only";
  }
  if (raw === "both" || raw === "都要" || raw === "eat_and_watch") return "both";
  return null;
}

function normalizeHmFromChineseHour(
  hourRaw: number,
  message: string,
  kind: "latest" | "earliest",
): string | null {
  let h = hourRaw;
  if (h >= 1 && h <= 11 && /(今晚|开场|晚上|约会|电影)/.test(message)) {
    h += 12;
  }
  if (h < 0 || h > 23) return null;
  void kind;
  return `${String(h).padStart(2, "0")}:00`;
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
  const resolved = resolveRelativeDatePhrase(date || "今晚", now);
  if (resolved) date = resolved;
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
    // C21f：预算可缺，不做预算比对；用 0 表示未设
    budget_yuan = 0;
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

  const activities =
    parseActivitiesRaw(obj.activities) ??
    parseActivitiesRaw(obj.activity) ??
    "both";

  return {
    ok: true,
    requirements: {
      date,
      party_size,
      budget_yuan: Math.round(budget_yuan),
      no_spicy: Boolean(obj.no_spicy ?? obj.noSpicy),
      vegetarian: Boolean(obj.vegetarian),
      no_cilantro: Boolean(obj.no_cilantro ?? obj.noCilantro),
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
      activities,
      ...(obj.evening === true || obj.evening === "true"
        ? { evening: true }
        : obj.evening === false || obj.evening === "false"
          ? { evening: false }
          : {}),
    },
  };
}

/**
 * 在 parse 前补默认：没提人数 → 2；date 缺省今晚。
 * 供对话层使用；纯 parseDateRequirements 仍对缺人数反问（保住旧单测）。
 */
export function applyRequirementDefaults(
  raw: Record<string, unknown>,
  message: string,
  now: Date = new Date(),
): { raw: Record<string, unknown>; defaultedPartySize: boolean; defaultedBudget: boolean } {
  const out = { ...raw };
  let defaultedPartySize = false;
  let defaultedBudget = false;

  if (out.party_size == null && out.partySize == null) {
    const inferred = inferPartySize(message);
    out.party_size = inferred ?? 2;
    defaultedPartySize = inferred == null;
  }

  if (out.date == null || out.date === "") {
    out.date = "今晚";
  } else if (typeof out.date === "string") {
    const resolved = resolveRelativeDatePhrase(out.date, now);
    if (resolved) out.date = resolved;
  }

  if (out.budget_yuan == null && out.budgetYuan == null && out.budget == null) {
    // 未给预算：parse 用 0，排方案时不做预算比对
    out.budget_yuan = 0;
    defaultedBudget = true;
  }

  if (out.activities == null && out.activity == null) {
    out.activities = inferActivities(message);
  }

  return { raw: out, defaultedPartySize, defaultedBudget };
}

/** 合并先前条件与本轮抽取：本轮有值覆盖，没提的沿用 */
export function mergeDateRequirements(
  previous: DateRequirements | null | undefined,
  next: DateRequirements,
): DateRequirements {
  if (!previous) return next;
  return {
    date: next.date || previous.date,
    party_size: next.party_size || previous.party_size,
    budget_yuan:
      next.budget_yuan > 0 ? next.budget_yuan : previous.budget_yuan > 0 ? previous.budget_yuan : 0,
    no_spicy: next.no_spicy || previous.no_spicy,
    vegetarian: next.vegetarian || previous.vegetarian,
    no_cilantro: next.no_cilantro || previous.no_cilantro,
    film_keyword:
      next.film_keyword != null && next.film_keyword !== ""
        ? next.film_keyword
        : previous.film_keyword,
    latest_show_start:
      next.latest_show_start !== undefined
        ? next.latest_show_start
        : previous.latest_show_start,
    earliest_show_start:
      next.earliest_show_start !== undefined
        ? next.earliest_show_start
        : previous.earliest_show_start,
    order: next.order ?? previous.order,
    dinner_minutes: next.dinner_minutes || previous.dinner_minutes,
    activities: next.activities ?? previous.activities ?? "both",
    // 改了日期但没再说晚上时，沿用上一轮的「晚上」
    ...(next.evening !== undefined
      ? { evening: next.evening }
      : previous.evening !== undefined
        ? { evening: previous.evening }
        : {}),
  };
}

/**
 * 本轮增量补丁：只写入用户这句里明确改到的字段。
 * 用于「改成 9 点后开场」这类只改开场条件的追问。
 */
export function extractRequirementPatch(
  message: string,
  now: Date = new Date(),
): Partial<DateRequirements> {
  const patch: Partial<DateRequirements> = {};
  const party = inferPartySize(message);
  if (party != null) patch.party_size = party;

  if (EAT_ONLY.test(message) || WATCH_ONLY.test(message) || /约会/.test(message)) {
    patch.activities = inferActivities(message);
  }

  if (/不吃辣|不要辣|忌辣|她不吃辣|他不吃辣/.test(message)) patch.no_spicy = true;
  if (/素食|不吃肉/.test(message)) patch.vegetarian = true;
  if (/不吃香菜|不要香菜|忌香菜/.test(message)) patch.no_cilantro = true;
  if (/先看后吃/.test(message)) patch.order = "watch_then_eat";
  if (/先吃后看/.test(message)) patch.order = "eat_then_watch";

  const budget = message.match(/预算\s*(\d+)/) ?? message.match(/(\d+)\s*元/);
  if (budget?.[1]) patch.budget_yuan = Number(budget[1]);

  if (/今晚|今天/.test(message)) patch.date = beijingYmd(now);
  if (/明天|明晚/.test(message)) patch.date = addBeijingDays(beijingYmd(now), 1);
  if (mentionsEvening(message)) patch.evening = true;
  else if (mentionsDaytime(message)) patch.evening = false;

  const film = message.match(/《([^》]+)》/) ?? message.match(/看(?:成)?[《"]?([^\s》"]+电影|[^\s》"]{2,12})/);
  if (/改成看|换成看|想看|改看/.test(message) && film?.[1]) {
    patch.film_keyword = film[1]!.replace(/电影$/, "");
  } else if (/《([^》]+)》/.test(message)) {
    const m = message.match(/《([^》]+)》/);
    if (m?.[1]) patch.film_keyword = m[1];
  }

  const latest = message.match(/(\d{1,2})\s*[：:点]\s*(\d{0,2})\s*前(?:开场)?/);
  if (latest?.[1]) {
    const hm = normalizeHmFromChineseHour(Number(latest[1]), message, "latest");
    if (hm) {
      patch.latest_show_start = hm;
      patch.earliest_show_start = null;
    }
  }

  const earliest =
    message.match(/(\d{1,2})\s*[：:点]\s*(\d{0,2})\s*后(?:开场)?/) ??
    message.match(/(\d{1,2})\s*[：:]\s*(\d{2})\s*后/);
  if (earliest?.[1]) {
    let h = Number(earliest[1]);
    const mins = earliest[2] ? Number(earliest[2]) : 0;
    if (h >= 1 && h <= 11 && /(今晚|开场|晚上|约会|电影)/.test(message)) h += 12;
    if (h >= 0 && h <= 23) {
      patch.earliest_show_start = `${String(h).padStart(2, "0")}:${String(mins || 0).padStart(2, "0")}`;
      // 「改成 9 点后」通常同时取消「最晚开场」上限
      if (/改成|换成|改成看/.test(message) || /后开场|后都有/.test(message)) {
        patch.latest_show_start = null;
      }
    }
  }

  // 「9 点后开场」简写
  const afterOnly = message.match(/改成\s*(\d{1,2})\s*点\s*后/);
  if (afterOnly?.[1] && patch.earliest_show_start == null) {
    const hm = normalizeHmFromChineseHour(Number(afterOnly[1]), message, "earliest");
    if (hm) {
      patch.earliest_show_start = hm;
      patch.latest_show_start = null;
    }
  }

  void parseYmd;
  return patch;
}

/** 启发式：从中文一句话里抠出常见字段（假模型 / 无模型时的兜底） */
export function heuristicExtractRequirements(
  message: string,
  now: Date = new Date(),
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    date: "今晚",
    order: "eat_then_watch",
    activities: inferActivities(message),
  };

  const party = inferPartySize(message);
  if (party != null) out.party_size = party;

  const budget = message.match(/预算\s*(\d+)/) ?? message.match(/(\d+)\s*元/);
  if (budget?.[1]) out.budget_yuan = Number(budget[1]);

  if (/不吃辣|不要辣|忌辣/.test(message)) out.no_spicy = true;
  if (/素食|不吃肉/.test(message)) out.vegetarian = true;
  if (/不吃香菜|不要香菜|忌香菜/.test(message)) out.no_cilantro = true;
  if (/先看后吃/.test(message)) out.order = "watch_then_eat";
  if (/先吃后看/.test(message)) out.order = "eat_then_watch";

  const latest = message.match(/(\d{1,2})\s*点\s*前(?:开场)?/);
  if (latest?.[1]) {
    const hm = normalizeHmFromChineseHour(Number(latest[1]), message, "latest");
    if (hm) out.latest_show_start = hm;
  }

  const earliest =
    message.match(/(\d{1,2})\s*[：:点]\s*(\d{0,2})\s*后(?:开场)?/) ??
    message.match(/(\d{1,2})\s*[：:]\s*(\d{2})\s*后/);
  if (earliest?.[1]) {
    let h = Number(earliest[1]);
    const mins = earliest[2] ? Number(earliest[2]) : 0;
    if (h >= 1 && h <= 11 && /(今晚|开场|晚上|约会|电影)/.test(message)) h += 12;
    if (h >= 0 && h <= 23) {
      out.earliest_show_start = `${String(h).padStart(2, "0")}:${String(mins || 0).padStart(2, "0")}`;
    }
  }

  const film = message.match(/《([^》]+)》/);
  if (film?.[1]) out.film_keyword = film[1];

  if (/明天|明晚/.test(message)) out.date = "明天";
  if (mentionsEvening(message)) out.evening = true;
  else if (mentionsDaytime(message)) out.evening = false;
  void now;
  return out;
}

/** 把 patch 叠到 previous 上再 parse */
export function applyPatchToRequirements(
  previous: DateRequirements | null | undefined,
  patch: Partial<DateRequirements>,
  now: Date = new Date(),
): RequirementsParseResult {
  const base: Record<string, unknown> = previous
    ? { ...previous }
    : {
        date: "今晚",
        party_size: 2,
        budget_yuan: 0,
        order: "eat_then_watch",
        activities: "both",
      };
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) base[key] = value;
  }
  return parseDateRequirements(base, now);
}
