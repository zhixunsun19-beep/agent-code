/**
 * 约会规划对话入口（C21b）：启发式/模型抽需求 → 代码排方案 → 大白话解释。
 */

import { randomUUID } from "node:crypto";

import type { ChatModel } from "@agent-code/agent-core";

import { buildAssistantHttpClient } from "./tools";
import { buildDatePlans, formatPlansForReply, type DatePlanOption } from "./plan-flow";
import {
  heuristicExtractRequirements,
  parseDateRequirements,
  type DateRequirements,
} from "./requirements";

export type DateChatResult = {
  reply: string;
  traceId: string;
  requirements: DateRequirements | null;
  options: DatePlanOption[];
  ask_again: boolean;
};

function looksLikeDateRequest(message: string): boolean {
  return /吃饭|看电影|约会|影院|餐厅|预算|开场/.test(message);
}

/**
 * 尝试用模型抽出 JSON；失败则启发式。假模型无剧本时走启发式。
 */
async function extractRequirements(
  message: string,
  chatModel: ChatModel,
  now: Date,
): Promise<ReturnType<typeof parseDateRequirements>> {
  try {
    const result = await chatModel.chat({
      system:
        '从用户话里抽出约会 JSON，只输出 JSON 对象，字段：date, party_size, budget_yuan, no_spicy, film_keyword, latest_show_start, earliest_show_start, order(eat_then_watch|watch_then_eat)。今晚的 date 填 "今晚"。',
      history: [],
      message,
    });
    const text = result.content.trim();
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]) as unknown;
      const validated = parseDateRequirements(parsed, now);
      if (validated.ok) return validated;
      // 缺字段时若启发式能补全则合并
      const merged = {
        ...(heuristicExtractRequirements(message, now) as object),
        ...(parsed as object),
      };
      return parseDateRequirements(merged, now);
    }
  } catch {
    // fall through
  }
  return parseDateRequirements(heuristicExtractRequirements(message, now), now);
}

export async function runDatePlanningChat(input: {
  message: string;
  chatModel: ChatModel;
  apiBaseUrl: string;
  clientToken: string;
  fetchImpl?: typeof fetch;
  now?: Date;
  traceId?: string;
}): Promise<DateChatResult> {
  const now = input.now ?? new Date();
  const traceId = input.traceId ?? randomUUID();

  if (!looksLikeDateRequest(input.message)) {
    return {
      reply: "",
      traceId,
      requirements: null,
      options: [],
      ask_again: false,
    };
  }

  const parsed = await extractRequirements(input.message, input.chatModel, now);
  if (!parsed.ok) {
    return {
      reply: parsed.ask,
      traceId,
      requirements: null,
      options: [],
      ask_again: true,
    };
  }

  const client = buildAssistantHttpClient({
    apiBaseUrl: input.apiBaseUrl,
    clientToken: input.clientToken,
    traceId,
    fetchImpl: input.fetchImpl,
  });

  const plans = await buildDatePlans({
    client,
    requirements: parsed.requirements,
    now,
  });

  let reply = formatPlansForReply(plans);

  // 可选：让模型用大白话解释取舍，但时间价格仍以代码为准（附加在代码摘要后）
  if (plans.options.length > 0) {
    try {
      const explain = await input.chatModel.chat({
        system:
          "用一两句中文解释为什么推荐这些方案的取舍。不要复述或修改具体时间和价格数字。",
        history: [],
        message: `用户说：${input.message}\n方案摘要：\n${reply}`,
      });
      if (explain.content.trim()) {
        reply = `${reply}\n\n${explain.content.trim()}`;
      }
    } catch {
      // ignore
    }
  }

  return {
    reply,
    traceId,
    requirements: plans.requirements,
    options: plans.options,
    ask_again: false,
  };
}
