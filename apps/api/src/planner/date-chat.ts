/**
 * 约会规划对话入口（C21b / C21f）：
 * 抽需求（最多 1 次模型）→ 代码排方案 → 组织回复（最多 1 次模型）。
 * 注入时钟、合并会话条件、追问只读查询、失败双路方案。
 */

import { randomUUID } from "node:crypto";

import type { ChatModel } from "@agent-code/agent-core";

import { beijingHm, beijingYmd, formatBeijingNowForPrompt } from "../beijing-time";
import {
  getConversationOptions,
  getConversationRequirements,
  getConversationState,
  setConversationOptions,
  setConversationRequirements,
} from "./conversation-state";
import {
  formatMenuFollowUpReply,
  looksLikeMenuFollowUp,
  looksLikePlanConfirm,
} from "./confirm-flow";
import { buildAssistantHttpClient } from "./tools";
import {
  buildDatePlansWithAlternatives,
  formatAlternativePathsForReply,
  formatChineseDateLabel,
  formatPlansForReply,
  formatShowtimesList,
  type DatePlanOption,
} from "./plan-flow";
import {
  applyPatchToRequirements,
  applyRequirementDefaults,
  extractRequirementPatch,
  heuristicExtractRequirements,
  mergeDateRequirements,
  parseDateRequirements,
  type DateRequirements,
} from "./requirements";
import {
  asksUserForDate,
  sanitizeAssistantReply,
  stripAgentOverreach,
} from "./reply-sanitize";
import { scrubExcludedText, type DietaryExclusion } from "./dietary-exclusion";
import { beijingHmFromIso, hmToMinutes } from "./schedule";
import {
  ASSISTANT_MERCHANT_TIMEOUT_MS,
  ASSISTANT_MODEL_TIMEOUT_MS,
  ASSISTANT_TOTAL_TIMEOUT_MS,
} from "./timeouts";

export type DateChatMetrics = {
  modelCalls: number;
  modelMs: number;
  merchantMs: number;
  merchantCalls: number;
  totalMs: number;
};

export type DateChatResult = {
  reply: string;
  traceId: string;
  conversationId: string;
  requirements: DateRequirements | null;
  options: DatePlanOption[];
  /** 是否用新方案替换前端卡片；追问菜单时为 false */
  options_replaced: boolean;
  ask_again: boolean;
  metrics: DateChatMetrics;
  /** 是否走了约会规划路径（false 时路由应回落到通用 chat） */
  handled: boolean;
  /** 本轮未调商家（菜单追问等） */
  skipped_merchant?: boolean;
};

function looksLikeDateRequest(message: string): boolean {
  // 付款/退票由路由层短路，不要当成约会排程把「查商家中」挂住
  if (/直接付|帮我付|代付|替我付|退票|退款/.test(message)) return false;
  return /吃饭|看电影|约会|影院|餐厅|预算|开场|场次|订位|改成|换成|不吃辣|方案|就吃饭|团聚/.test(
    message,
  );
}

export { looksLikeMenuFollowUp, looksLikePlanConfirm };

/** 「还有别的吗」「换一批」：同样条件，给没出现过的新组合 */
export function looksLikeMoreOptions(message: string): boolean {
  return /还有(别的|其他|其它|没有别的)|换(一批|几个|一套|个别的)|别的方案|其他方案|再来(几|一)套|还有吗|有没有别的/.test(
    message,
  );
}

function looksLikeShowtimeLookup(message: string): boolean {
  const normalized = message.replace(/：/g, ":");
  return (
    /(都有什么|有哪些|列(一?下|出)|还有什么).{0,12}(场次|开场)|(场次|开场).{0,12}(都有什么|有哪些|列出)/.test(
      normalized,
    ) || /今晚.{0,8}\d{1,2}\s*[:点].{0,6}后/.test(normalized)
  );
}

function looksLikeHoursLookup(message: string): boolean {
  return /几点关门|营业到几点|营业时间|开门吗/.test(message);
}

async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label}_timeout`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function callModelOnce(
  chatModel: ChatModel,
  args: Parameters<ChatModel["chat"]>[0],
  timeoutMs: number,
  metrics: DateChatMetrics,
  retry: boolean,
): Promise<Awaited<ReturnType<ChatModel["chat"]>>> {
  const run = async () => {
    const started = Date.now();
    metrics.modelCalls += 1;
    try {
      return await withTimeout(chatModel.chat(args), timeoutMs, "model");
    } finally {
      metrics.modelMs += Date.now() - started;
    }
  };
  try {
    return await run();
  } catch (error) {
    if (!retry) throw error;
    return await run();
  }
}

/**
 * 尝试用模型抽出 JSON；失败则启发式。假模型无剧本时走启发式。
 * 只读：失败自动重试 1 次。
 */
async function extractRequirements(
  message: string,
  chatModel: ChatModel,
  now: Date,
  metrics: DateChatMetrics,
  modelTimeoutMs: number,
  previous: DateRequirements | null,
): Promise<{
  requirements: DateRequirements | null;
  ask: string | null;
  defaultedPartySize: boolean;
  defaultedBudget: boolean;
}> {
  const nowLabel = formatBeijingNowForPrompt(now);
  const patch = extractRequirementPatch(message, now);

  // 有先前条件且本句主要是补丁 → 直接合并，少调模型
  if (previous && Object.keys(patch).length > 0 && !looksLikeFreshPlan(message)) {
    const merged = applyPatchToRequirements(previous, patch, now);
    if (merged.ok) {
      return {
        requirements: merged.requirements,
        ask: null,
        defaultedPartySize: false,
        defaultedBudget: merged.requirements.budget_yuan <= 0,
      };
    }
  }

  let modelRaw: Record<string, unknown> | null = null;
  try {
    const result = await callModelOnce(
      chatModel,
      {
        system: `现在是 ${nowLabel}。从用户话里抽出约会 JSON，只输出 JSON 对象，字段：date, party_size, budget_yuan, no_spicy, film_keyword, latest_show_start, earliest_show_start, order(eat_then_watch|watch_then_eat), activities(eat_only|watch_only|both)。「就吃饭就行/只吃饭/吃个饭」→ eat_only；「只看电影/看个电影」→ watch_only；两样都提或约会 → both；说不清默认 both。相对日期（今晚/明天/周六）保留原词或填 YYYY-MM-DD 均可，服务端会换算。你知道当前时间，不要让用户告诉你日期。人数可用常识推断（和女朋友→2）。`,
        history: [],
        message,
      },
      modelTimeoutMs,
      metrics,
      true,
    );
    const text = result.content.trim();
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      modelRaw = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
    }
  } catch {
    // fall through to heuristic
  }

  const heuristic = heuristicExtractRequirements(message, now);
  const mergedRaw = {
    ...heuristic,
    ...(modelRaw ?? {}),
    ...Object.fromEntries(
      Object.entries(patch).filter(([, v]) => v !== undefined),
    ),
  };

  const { raw, defaultedPartySize, defaultedBudget } = applyRequirementDefaults(
    mergedRaw,
    message,
    now,
  );
  const parsed = parseDateRequirements(raw, now);
  if (!parsed.ok) {
    // 有先前条件时尽量合并补丁
    if (previous) {
      const again = applyPatchToRequirements(previous, patch, now);
      if (again.ok) {
        return {
          requirements: again.requirements,
          ask: null,
          defaultedPartySize: false,
          defaultedBudget: again.requirements.budget_yuan <= 0,
        };
      }
    }
    return {
      requirements: null,
      ask: parsed.ask,
      defaultedPartySize,
      defaultedBudget,
    };
  }

  if (previous) {
    // 追问时模型会把整句重新猜一遍；这句话没提到的条件一律沿用上一轮，
    // 免得「换个餐厅」被猜成只吃饭、人数被重置成默认值。
    const fresh = { ...parsed.requirements };
    if (patch.activities === undefined && !/电影|影院|场次|吃饭|用餐|约会/.test(message)) {
      fresh.activities = previous.activities;
      fresh.order = previous.order;
    }
    if (patch.party_size === undefined && !/\d+\s*(?:个)?人|[两二三四五六七八九十]\s*(?:个)?人|几个人/.test(message)) {
      fresh.party_size = previous.party_size;
    }
    if (patch.budget_yuan === undefined) fresh.budget_yuan = previous.budget_yuan;
    if (patch.date === undefined && !/周[一二三四五六日天]|星期|后天|\d+\s*[月号日]/.test(message)) {
      fresh.date = previous.date;
    }
    if (patch.evening === undefined) fresh.evening = previous.evening;
    return {
      requirements: mergeDateRequirements(previous, fresh),
      ask: null,
      defaultedPartySize: false,
      defaultedBudget: fresh.budget_yuan <= 0,
    };
  }

  return {
    requirements: parsed.requirements,
    ask: null,
    defaultedPartySize,
    defaultedBudget,
  };
}

/** cards 模式：一两句结论 + 指向卡片；细节不在文字里重复 */
function formatCardsHeadline(input: {
  prefix: string;
  options: DatePlanOption[];
  onlyOneNote: string | null;
}): string {
  const days = new Set(
    input.options
      .map((o) => o.dinner_start ?? o.show_start)
      .filter((iso): iso is string => Boolean(iso))
      .map((iso) => beijingYmd(new Date(iso))),
  );
  const dateLabel = days.size === 1 ? formatChineseDateLabel([...days][0]!) : "";
  const parts: string[] = [];
  if (input.prefix.trim()) parts.push(input.prefix.trim());
  const count = input.options.length;
  parts.push(
    `给你排了 ${count} 套${dateLabel ? `（${dateLabel}）` : ""}，细节在下面的方案卡片里；看中哪套点卡片上的「选这套」，或者直接回我「选方案 N」。`,
  );
  if (input.onlyOneNote && (count === 1 || input.onlyOneNote.startsWith("合适的餐厅只有"))) {
    parts.push(`（${input.onlyOneNote}）`);
  }
  return parts.join("\n\n");
}

function looksLikeFreshPlan(message: string): boolean {
  return /吃饭.*电影|电影.*吃饭|约会|预算\s*\d+/.test(message);
}

async function runShowtimeLookup(input: {
  message: string;
  requirements: DateRequirements;
  client: ReturnType<typeof buildAssistantHttpClient>;
  now: Date;
}): Promise<{ reply: string; options: DatePlanOption[] }> {
  const req = input.requirements;
  const discovery = await input.client.discover();
  if (discovery.status !== 200) {
    return { reply: "刚才去问商场时卡住了，我再帮你试一次就好。", options: [] };
  }
  const agents =
    (
      discovery.body as {
        agents?: Array<{ card: string; business_type?: string }>;
      }
    ).agents ?? [];
  const mall = agents.find((a) => a.business_type === "mall");
  const mallId = mall?.card.match(/\/api\/agents\/([^/]+)\/card/)?.[1];
  if (!mallId) return { reply: "入口列表里没有商场。", options: [] };

  const cinemas = await input.client.searchMerchants(mallId, {
    type: "cinema",
    at: `${req.date}T18:00:00+08:00`,
  });
  const list = ((cinemas.body as { merchants?: Array<{ card_url: string }> }).merchants ??
    []) as Array<{ card_url: string }>;
  const cinemaAgentId = list[0]?.card_url.match(/\/api\/agents\/([^/]+)\/card/)?.[1];
  if (!cinemaAgentId) return { reply: "没找到影院。", options: [] };

  const showsRes = await input.client.callSkill(cinemaAgentId, "list_showtimes", {
    date: req.date,
  });
  const showtimes =
    ((showsRes.body as { showtimes?: Array<Record<string, unknown>> }).showtimes ?? []).filter(
      (s) => {
        const start = String(s.starts_at ?? "");
        if (!req.earliest_show_start) return true;
        return (
          hmToMinutes(beijingHmFromIso(start)) >= hmToMinutes(req.earliest_show_start!)
        );
      },
    );

  const reply = formatShowtimesList({
    date: req.date,
    earliest: req.earliest_show_start,
    showtimes: showtimes.map((s) => ({
      film_title: String(s.film_title ?? ""),
      starts_at: String(s.starts_at ?? ""),
      ends_at: s.ends_at ? String(s.ends_at) : undefined,
      format: s.format ? String(s.format) : null,
      price_cents: typeof s.price_cents === "number" ? s.price_cents : undefined,
      hall_name: s.hall_name ? String(s.hall_name) : undefined,
    })),
  });
  return { reply, options: [] };
}

function finalizeReply(text: string): string {
  let out = sanitizeAssistantReply(stripAgentOverreach(text));
  if (asksUserForDate(out)) {
    // 守卫：不应再问日期；改成用当前日期说明
    out = out
      .replace(/[^\n]*没有时钟[^\n]*/g, "")
      .replace(/[^\n]*告诉我今天的日期[^\n]*/g, "")
      .replace(/[^\n]*YYYY-MM-DD[^\n]*/g, "");
    out = `${out}\n（日期我这边已经按今天算好了，不用再确认。）`.trim();
  }
  // 前端 SimpleMarkdown 渲染 **加粗**；服务端只清「演示数据」与过多问句
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

export async function runDatePlanningChat(input: {
  message: string;
  chatModel: ChatModel;
  apiBaseUrl: string;
  clientToken: string;
  fetchImpl?: typeof fetch;
  now?: Date;
  traceId?: string;
  conversationId?: string;
  previousRequirements?: DateRequirements | null;
  modelTimeoutMs?: number;
  merchantTimeoutMs?: number;
  totalTimeoutMs?: number;
  onSkillCall?: (info: { skill: string; agentId: string; attempt: number }) => void;
  /**
   * 资料里已经知道的条件。只覆盖调用方明确给出的字段，避免模型改人数或预算。
   */
  requirementOverrides?: Partial<
    Pick<DateRequirements, "party_size" | "budget_yuan" | "no_spicy" | "vegetarian" | "no_cilantro">
  > | null;
  /**
   * full：方案逐条写进回复（商场助理旧行为）。
   * cards：前端有方案卡片，回复只写一两句结论，细节只在卡片里出现一次。
   */
  replyStyle?: "full" | "cards";
  /** 按忌口整家排除的店：不进模型输入，回复里含其名字/菜名的句子删掉 */
  exclusion?: DietaryExclusion | null;
}): Promise<DateChatResult> {
  const now = input.now ?? new Date();
  const traceId = input.traceId ?? randomUUID();
  const conversationId = input.conversationId?.trim() || traceId;
  const modelTimeoutMs = input.modelTimeoutMs ?? ASSISTANT_MODEL_TIMEOUT_MS;
  const merchantTimeoutMs = input.merchantTimeoutMs ?? ASSISTANT_MERCHANT_TIMEOUT_MS;
  const totalTimeoutMs = input.totalTimeoutMs ?? ASSISTANT_TOTAL_TIMEOUT_MS;
  const started = Date.now();

  const metrics: DateChatMetrics = {
    modelCalls: 0,
    modelMs: 0,
    merchantMs: 0,
    merchantCalls: 0,
    totalMs: 0,
  };

  const empty = (
    handled: boolean,
    reply = "",
    extra?: Partial<DateChatResult>,
  ): DateChatResult => ({
    reply,
    traceId,
    conversationId,
    requirements: getConversationRequirements(conversationId),
    options: getConversationOptions(conversationId),
    options_replaced: false,
    ask_again: false,
    metrics: { ...metrics, totalMs: Date.now() - started },
    handled,
    ...extra,
  });

  const previous =
    input.previousRequirements ?? getConversationRequirements(conversationId);
  const priorOptions = getConversationOptions(conversationId);
  const priorState = getConversationState(conversationId);

  // C21h：追问菜单 —— 直接用存下的那份，不重新配、不调商家
  if (looksLikeMenuFollowUp(input.message) && priorOptions.length > 0) {
    const reply = formatMenuFollowUpReply(
      priorOptions,
      priorState?.recommendedOptionId ?? null,
      input.message,
    );
    return empty(true, finalizeReply(reply), {
      options: priorOptions,
      options_replaced: false,
      skipped_merchant: true,
      requirements: previous,
    });
  }

  // 「行/ok」由 routes 层优先处理（需写库生成方案页）；此处若误入则放行
  if (looksLikePlanConfirm(input.message) && !looksLikeDateRequest(input.message)) {
    return empty(false);
  }

  const isLookup = looksLikeShowtimeLookup(input.message) || looksLikeHoursLookup(input.message);
  const wantsMore = Boolean(previous) && priorOptions.length > 0 && looksLikeMoreOptions(input.message);
  const isDate =
    looksLikeDateRequest(input.message) || (Boolean(previous) && isLookup) || wantsMore;

  if (!isDate && !isLookup) {
    return empty(false);
  }

  const deadline = started + totalTimeoutMs;

  const finish = async (work: () => Promise<DateChatResult>): Promise<DateChatResult> => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return {
        ...empty(true, "刚才想得有点久，我先把已查到的告诉你：暂时还没排完，点重试我继续。"),
        ask_again: false,
      };
    }
    try {
      return await withTimeout(work(), remaining, "total");
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes("timeout")) {
        return empty(
          true,
          "刚才去问商家时卡住了，我再帮你试一次就好",
        );
      }
      throw error;
    }
  };

  return finish(async () => {
    // 「还有别的吗」：条件不变，不让模型重猜
    const extracted =
      wantsMore && previous
        ? { requirements: { ...previous }, ask: null, defaultedPartySize: false, defaultedBudget: previous.budget_yuan <= 0 }
        : await extractRequirements(
            input.message,
            input.chatModel,
            now,
            metrics,
            modelTimeoutMs,
            previous,
          );

    if (!extracted.requirements) {
      // C21f：能默认的都默认了；仍失败则尽量不追问日期/人数
      const ask = extracted.ask ?? "";
      if (/几位|日期|预算/.test(ask) && previous) {
        // 用先前条件硬续
      } else if (/日期|YYYY/.test(ask)) {
        const forced = parseDateRequirements(
          {
            ...heuristicExtractRequirements(input.message, now),
            date: beijingYmd(now),
            party_size: 2,
            budget_yuan: 400,
            activities: "both",
          },
          now,
        );
        if (forced.ok) {
          extracted.requirements = forced.requirements;
          extracted.ask = null;
          extracted.defaultedPartySize = true;
        }
      }
    }

    if (!extracted.requirements) {
      return {
        reply: finalizeReply(
          extracted.ask && !/日期|YYYY|几位/.test(extracted.ask)
            ? extracted.ask
            : "先按 2 人、今晚来排；你再说一下预算或想看的片，我马上查。",
        ),
        traceId,
        conversationId,
        requirements: previous,
        options: priorOptions,
        options_replaced: false,
        ask_again: true,
        metrics: { ...metrics, totalMs: Date.now() - started },
        handled: true,
      };
    }

    const requirements = extracted.requirements;
    const overrides = input.requirementOverrides;
    if (overrides) {
      if (overrides.party_size != null) {
        requirements.party_size = overrides.party_size;
        extracted.defaultedPartySize = false;
      }
      if (overrides.budget_yuan != null && overrides.budget_yuan > 0) {
        requirements.budget_yuan = overrides.budget_yuan;
        extracted.defaultedBudget = false;
      }
      if (overrides.no_spicy) requirements.no_spicy = true;
      if (overrides.vegetarian) requirements.vegetarian = true;
      if (overrides.no_cilantro) requirements.no_cilantro = true;
    }
    setConversationRequirements(conversationId, requirements);

    const client = buildAssistantHttpClient({
      apiBaseUrl: input.apiBaseUrl,
      clientToken: input.clientToken,
      traceId,
      fetchImpl: input.fetchImpl,
      timeoutMs: merchantTimeoutMs,
      onSkillCall: input.onSkillCall,
    });

    // 追问只读：列场次
    if (looksLikeShowtimeLookup(input.message)) {
      const lookup = await runShowtimeLookup({
        message: input.message,
        requirements,
        client,
        now,
      });
      const m = client.metrics;
      metrics.merchantCalls += m.merchantCallCount;
      metrics.merchantMs += m.merchantMs;
      return {
        reply: finalizeReply(lookup.reply),
        traceId,
        conversationId,
        requirements,
        options: lookup.options.length > 0 ? lookup.options : priorOptions,
        options_replaced: lookup.options.length > 0,
        ask_again: false,
        metrics: { ...metrics, totalMs: Date.now() - started },
        handled: true,
      };
    }

    const shownIds = wantsMore ? priorOptions.map((o) => o.id) : [];
    const alt = await buildDatePlansWithAlternatives({
      client,
      // 已给过的方案只在本轮排程里靠后，不存进条件
      requirements: shownIds.length > 0 ? { ...requirements, avoid_option_ids: shownIds } : requirements,
      now,
    });
    const m = client.metrics;
    metrics.merchantCalls += m.merchantCallCount;
    metrics.merchantMs += m.merchantMs;

    let reply: string;
    let options: DatePlanOption[];

    if (alt.paths.length > 0) {
      reply = formatAlternativePathsForReply(alt);
      options = alt.paths.flatMap((p) => p.result.options);
    } else {
      reply = formatPlansForReply(alt.primary);
      options = alt.primary.options;
    }
    if (input.replyStyle === "cards" && options.length > 0) {
      reply = formatCardsHeadline({
        prefix: alt.paths.length > 0 ? alt.reply_prefix : "",
        options,
        onlyOneNote:
          alt.paths.length > 0
            ? alt.paths[0]?.result.only_one_note ?? null
            : alt.primary.only_one_note ?? null,
      });
    }

    if (wantsMore && options.length > 0) {
      const fresh = options.filter((o) => !shownIds.includes(o.id));
      if (fresh.length === 0) {
        reply = "按现在的条件（含忌口），能排的就是刚才那几套了。想换的话可以改时间、换一天或放宽预算。";
        options = [];
      } else {
        // 新组合放前面；卡片只给新的
        options = fresh;
        const lines = fresh.map((o, i) => {
          const parts = [
            o.restaurant_name,
            o.film_title ? `《${o.film_title}》${o.show_start ? ` ${beijingHmFromIso(o.show_start)} 开场` : ""}` : null,
          ].filter(Boolean);
          return `方案 ${i + 1}：${parts.join(" + ")}`;
        });
        reply =
          input.replyStyle === "cards"
            ? `又找了 ${fresh.length} 套之前没给过的组合：\n${lines.join("\n")}\n细节在下面的卡片里；看中了点「选这套」，或者回我「选方案 N」。`
            : reply;
      }
    }

        // 凌晨说「今晚」：按今天晚上排，并明说
    if (
      options.length > 0 &&
      !wantsMore &&
      requirements.evening &&
      requirements.date === beijingYmd(now) &&
      Number(beijingHm(now).slice(0, 2)) < 5
    ) {
      reply = `现在是凌晨 ${beijingHm(now)}，「今晚」按今天（${formatChineseDateLabel(requirements.date)}）晚上排。\n\n${reply}`;
    }

    // 一家店一套；若只有 N 家能坐得下，补一句
    if (
      options.length > 0 &&
      options.every((o) => o.activities === "eat_only") &&
      alt.primary.only_one_note
    ) {
      if (!reply.includes(alt.primary.only_one_note)) {
        reply = `${reply}\n\n（${alt.primary.only_one_note}）`;
      }
    }

    const notes: string[] = [];
    if (extracted.defaultedPartySize) {
      notes.push("先按 2 人算，不对告诉我");
    }
    if (extracted.defaultedBudget || requirements.budget_yuan <= 0) {
      notes.push("你没说预算，这轮先不做预算比对");
    }
    if (notes.length > 0) {
      reply = `${reply}\n\n（${notes.join("；")}）`;
    }

    // 第二轮模型：只组织语气，不改数字（可失败）；禁止表格
    // 「还有别的吗」：结论由代码说（新组合是哪几套），不再让模型对着新旧混在一起的方案评论
    if (options.length > 0 && !wantsMore && metrics.modelCalls < 2 && Date.now() < deadline - 1000) {
      try {
        const explain = await callModelOnce(
          input.chatModel,
          {
            system: `现在是 ${formatBeijingNowForPrompt(now)}。用一两句中文解释推荐取舍。不要复述或修改具体时间和价格数字。不要说「演示数据」「演示用」。不要说你没有时钟。不要问用户今天日期。不要输出 Markdown 表格或含 | 的表格行。不要提「摘要」「代码」「接口」「系统」这类词。不要提议替用户订位、锁座、出票或付款，也不要问「要不要重排/改时间」；用户自己会在方案页点按钮。不要提用户没说过的忌口。忌口是硬性要求：只谈下面列出的方案，不要推荐、也不要建议换成任何没列出的餐厅（包括辣的店）。先给结论，不要问句。`,
            history: [],
            message: scrubExcludedText(
              `用户说：${input.message}\n已排好的方案：\n${alt.paths.length > 0 ? formatAlternativePathsForReply(alt) : formatPlansForReply(alt.primary)}`,
              input.exclusion,
            ),
          },
          Math.min(modelTimeoutMs, deadline - Date.now()),
          metrics,
          true,
        );
        if (explain.content.trim()) {
          // 结构化排除：含被排除店名 / 菜名的句子整句删
          let tone = scrubExcludedText(stripAgentOverreach(explain.content.trim()), input.exclusion);
          // 模型常瞎说「两套路」；实际只有一条替代路时删掉这种话
          if (alt.paths.length < 2) {
            tone = tone
              .replace(/我同时给你两条路[^。\n]*[。\n]?/g, "")
              .replace(/两套路你挑一套就行[。.]?/g, "")
              .replace(/两条路你挑一条[^。\n]*[。\n]?/g, "")
              .trim();
          }
          if (input.replyStyle === "cards") {
            // 卡片里已有时间和价钱：语气段里带具体数字/逐条复述的行全部丢掉，避免文字和卡片重复
            tone = tone
              .split("\n")
              .filter(
                (line) =>
                  !/\d{1,2}[:：]\d{2}|\d+\s*元|¥\s*\d|^\s*[·•\-*]|方案\s*\d\s*[：:]|推荐「/.test(line),
              )
              .join("\n")
              .trim();
          }
          if (tone) {
            reply = `${reply}\n\n${tone}`;
          }
        }
      } catch {
        // ignore
      }
    }

    // 若模型仍追问日期：用当前日期自动重试一次组织回复
    if (asksUserForDate(reply) && metrics.modelCalls < 4) {
      try {
        const retry = await callModelOnce(
          input.chatModel,
          {
            system: `现在是 ${formatBeijingNowForPrompt(now)}。禁止询问日期。用中文简短确认方案。不要输出表格。`,
            history: [],
            message: reply,
          },
          modelTimeoutMs,
          metrics,
          false,
        );
        if (retry.content.trim() && !asksUserForDate(retry.content)) {
          reply =
            input.replyStyle === "cards"
              ? reply.replace(/[^\n]*(没有时钟|今天的日期|YYYY-MM-DD)[^\n]*/g, "").trim()
              : `${formatPlansForReply(alt.primary)}\n\n${retry.content.trim()}`;
        }
      } catch {
        // ignore
      }
    }

    if (options.length > 0) {
      setConversationOptions(conversationId, options, options[0]?.id ?? null);
    }

    return {
      reply: finalizeReply(scrubExcludedText(reply, input.exclusion)),
      traceId,
      conversationId,
      requirements,
      options,
      options_replaced: options.length > 0,
      ask_again: false,
      metrics: { ...metrics, totalMs: Date.now() - started },
      handled: true,
    };
  });
}
