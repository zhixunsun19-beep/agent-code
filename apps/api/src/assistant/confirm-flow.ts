/**
 * C21h：关键词确认「行/ok」→ 生成草稿方案页（不订位）；菜单追问 → 原样转述存下的菜单。
 */

import type { DatePlanOption } from "./plan-flow";
import { formatStoredMenuForReply } from "./plan-flow";

/** 用户确认要出方案页（不靠模型） */
export function looksLikePlanConfirm(message: string): boolean {
  const t = message.trim();
  if (
    /^(行|好|好的|可以|ok|OK|Okay|okay|就这个|就它吧|就它|就这套)[.!！。～~]*$/i.test(
      t,
    )
  ) {
    return true;
  }
  if (/^方案\s*[一二三四五六七八九十\d]+[.!！。～~]*$/.test(t)) {
    return true;
  }
  if (/^(日料|川味|川菜).{0,6}(那个|这套|吧)?[.!！。～~]*$/.test(t)) {
    return true;
  }
  return /下单按钮|怎么订|订位按钮|订位在哪|怎么下单|选这套/.test(t);
}

/** 用户追问完整菜单 */
export function looksLikeMenuFollowUp(message: string): boolean {
  return /菜单是什么|具体(的)?菜单|具体点了什么|点了什么菜|都有什么菜|完整菜单|详细菜单|配了什么菜/.test(
    message,
  );
}

/** 从用户话里解析选中的方案下标（0-based）；点名店名/方案 N */
export function resolveSelectedOption(
  message: string,
  options: DatePlanOption[],
  recommendedOptionId: string | null,
): DatePlanOption | null {
  if (options.length === 0) return null;

  const schemeMatch = message.match(/方案\s*([一二三四五六七八九十\d]+)/);
  if (schemeMatch) {
    const raw = schemeMatch[1]!;
    const map: Record<string, number> = {
      一: 1,
      二: 2,
      三: 3,
      四: 4,
      五: 5,
      六: 6,
      七: 7,
      八: 8,
      九: 9,
      十: 10,
    };
    const n = map[raw] ?? Number(raw);
    if (Number.isInteger(n) && n >= 1 && n <= options.length) {
      return options[n - 1]!;
    }
  }

  for (const opt of options) {
    if (opt.restaurant_name && message.includes(opt.restaurant_name)) {
      return opt;
    }
    if (opt.film_title && message.includes(opt.film_title)) {
      return opt;
    }
    if (/日料/.test(message) && opt.restaurant_name && /日料|寿司/.test(opt.restaurant_name)) {
      return opt;
    }
    if (/川味|川菜/.test(message) && opt.restaurant_name && /川/.test(opt.restaurant_name)) {
      return opt;
    }
  }

  if (recommendedOptionId) {
    const rec = options.find((o) => o.id === recommendedOptionId);
    if (rec) return rec;
  }
  return options[0] ?? null;
}

export function formatMenuFollowUpReply(
  options: DatePlanOption[],
  recommendedOptionId: string | null,
  message: string,
): string {
  const opt = resolveSelectedOption(message, options, recommendedOptionId);
  if (!opt) {
    return "还没有方案菜单可展示。先告诉我需求，我给你出方案。";
  }
  return formatStoredMenuForReply(opt);
}

export function formatConfirmPlanReply(planUrl: string): string {
  return `方案页在这：[打开方案页](${planUrl})，在里面点订位，再去店家确认页点一次就订好了。`;
}

export function formatNoPlanYetReply(): string {
  return "先告诉我需求，我给你出方案。";
}

/** 引导话术：有方案时指向卡片按钮；无方案时不要提方案页 */
export const GUIDE_SELECT_CARD =
  "点聊天里方案卡片上的「选这套」，再在方案页确认订位。";

export const GUIDE_NEED_REQUIREMENTS = "先告诉我需求，我给你出方案。";

export const QUERY_ONLY_LIMIT_ONCE =
  "我只能查、不能替你订；要订的话点方案卡片「选这套」。";
