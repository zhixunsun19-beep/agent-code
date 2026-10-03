import { ModelError } from "./errors";
import type {
  ChatMessage,
  ChatModel,
  ChatRequest,
  ChatResult,
  ToolCall,
  ToolRound,
} from "./types";

/** 只描述我们用到的那一点 fetch，测试里好替换 */
export type FetchLike = (
  url: string,
  init: {
    method: "POST";
    headers: Record<string, string>;
    body: string;
    signal: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export type OpenAICompatibleOptions = {
  baseUrl: string;
  modelName: string;
  apiKey: string;
  /** 默认 30000 */
  timeoutMs?: number;
  /** 默认用 Node 自带的 globalThis.fetch；测试里传假的 */
  fetch?: FetchLike;
  /**
   * MiMo 官方建议调工具时关掉「思考」，否则工具申请偶尔会混进思考文字里。
   * 只有显式传 "disabled" 才在请求体里加 `thinking`，别家模型不传即可。
   */
  thinking?: "disabled";
};

const DEFAULT_TIMEOUT_MS = 30000;

/** 发出去的 tool_calls 元素，OpenAI 兼容格式 */
type WireToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

/** 发出去的一条消息 */
type WireMessage =
  | { role: "system" | "user"; content: string }
  | {
      role: "assistant";
      content: string;
      tool_calls?: WireToolCall[];
      reasoning_content?: string;
    }
  | { role: "tool"; tool_call_id: string; content: string };

/** 对方返回里我们只取这一点 */
type ChatCompletionPayload = {
  choices?: Array<{
    message?: {
      content?: unknown;
      tool_calls?: unknown;
      reasoning_content?: unknown;
    };
  }>;
};

function historyMessage(item: ChatMessage): WireMessage {
  return item.role === "assistant"
    ? { role: "assistant", content: item.content }
    : { role: "user", content: item.content };
}

/** 把已经发生的工具来回按顺序追加上去 */
function appendToolRounds(target: WireMessage[], rounds: ToolRound[]): void {
  for (const round of rounds) {
    const assistant: {
      role: "assistant";
      content: string;
      tool_calls: WireToolCall[];
      reasoning_content?: string;
    } = {
      role: "assistant",
      // 一律写字符串，不写 null（社区反馈：content 为 null 时第二轮可能被拒）
      content: round.assistantContent,
      tool_calls: round.toolCalls.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: call.arguments },
      })),
    };

    if (typeof round.reasoningContent === "string" && round.reasoningContent !== "") {
      assistant.reasoning_content = round.reasoningContent;
    }

    target.push(assistant);

    for (const result of round.results) {
      target.push({ role: "tool", tool_call_id: result.toolCallId, content: result.content });
    }
  }
}

/** 逐项检查一个 tool_call，任何一项不满足就不猜、不修，直接当作无法解析 */
function parseToolCall(value: unknown): ToolCall | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }

  const call = value as { id?: unknown; type?: unknown; function?: unknown };

  if (call.type !== "function") {
    return null;
  }

  if (typeof call.id !== "string" || call.id === "") {
    return null;
  }

  if (typeof call.function !== "object" || call.function === null) {
    return null;
  }

  const fn = call.function as { name?: unknown; arguments?: unknown };

  if (typeof fn.name !== "string" || typeof fn.arguments !== "string") {
    return null;
  }

  return { id: call.id, name: fn.name, arguments: fn.arguments };
}

function readReasoning(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim() !== "") {
    return value;
  }

  return undefined;
}

/**
 * OpenAI 兼容接口的真模型实现。
 *
 * 创建时**不发任何请求**。请求体只放标准字段（model / messages / stream），
 * 再加上按需的 tools / thinking —— 不发 tool_choice、strict、temperature、
 * max_tokens 这些厂商标配或私有字段，换一家「OpenAI 兼容」的服务只改配置。
 */
export function createOpenAICompatibleChatModel(
  options: OpenAICompatibleOptions,
): ChatModel {
  // key 只活在这个闭包里，不做成对象属性 —— JSON.stringify(model)、打日志都带不出去
  const { apiKey, modelName, thinking } = options;

  const url = `${options.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const doFetch: FetchLike = options.fetch ?? (globalThis.fetch as FetchLike);

  return {
    provider: "openai_compatible",
    modelName,

    async chat(request: ChatRequest): Promise<ChatResult> {
      const messages: WireMessage[] = [
        { role: "system", content: request.system },
        ...request.history.map(historyMessage),
        { role: "user", content: request.message },
      ];

      appendToolRounds(messages, request.toolRounds ?? []);

      const body: Record<string, unknown> = { model: modelName, messages, stream: false };

      // 只有本次请求真有工具时才发 tools
      if (request.tools && request.tools.length > 0) {
        body.tools = request.tools.map((tool) => ({
          type: "function",
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema,
          },
        }));
      }

      if (thinking === "disabled") {
        body.thinking = { type: "disabled" };
      }

      const serialized = JSON.stringify(body);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      let raw: string;

      try {
        const response = await doFetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: serialized,
          signal: controller.signal,
        });

        if (!response.ok) {
          // 故意不读对方的响应体 —— 里面可能有敏感内容，不进我们的错误信息
          throw new ModelError(`模型接口返回 HTTP ${response.status}`, "http", response.status);
        }

        // 读响应体也算在超时里，所以放在同一个 try 内
        raw = await response.text();
      } catch (error) {
        if (error instanceof ModelError) {
          throw error;
        }

        if (controller.signal.aborted) {
          throw new ModelError("模型接口超时", "timeout");
        }

        throw new ModelError("模型接口连接失败", "network");
      } finally {
        clearTimeout(timer);
      }

      let payload: ChatCompletionPayload | null;

      try {
        payload = JSON.parse(raw) as ChatCompletionPayload | null;
      } catch {
        throw new ModelError("模型返回的内容无法解析", "bad_response");
      }

      const message = payload?.choices?.[0]?.message;

      if (typeof message !== "object" || message === null) {
        throw new ModelError("模型返回的内容无法解析", "bad_response");
      }

      const reasoningContent = readReasoning(message.reasoning_content);
      const rawToolCalls = message.tool_calls;

      // 模型申请调工具：逐个校验，不合格就整体当作无法解析
      if (Array.isArray(rawToolCalls) && rawToolCalls.length > 0) {
        const toolCalls: ToolCall[] = [];

        for (const item of rawToolCalls) {
          const parsed = parseToolCall(item);

          if (!parsed) {
            throw new ModelError("模型返回的内容无法解析", "bad_response");
          }

          toolCalls.push(parsed);
        }

        const content = typeof message.content === "string" ? message.content.trim() : "";
        const result: ChatResult = { content, model: modelName, toolCalls };

        if (reasoningContent !== undefined) {
          result.reasoningContent = reasoningContent;
        }

        return result;
      }

      // 没有工具申请：走老路，content 必须是 trim 后非空的字符串
      const content = message.content;

      if (typeof content !== "string" || content.trim() === "") {
        throw new ModelError("模型返回的内容无法解析", "bad_response");
      }

      const trimmed = content.trim();

      // MiMo 偶尔会把工具申请写成文字塞进 content。绝不解析、绝不执行 —— 当作模型故障。
      if (/<tool_call/i.test(trimmed)) {
        throw new ModelError("模型返回的内容无法解析", "bad_response");
      }

      const result: ChatResult = { content: trimmed, model: modelName };

      if (reasoningContent !== undefined) {
        result.reasoningContent = reasoningContent;
      }

      return result;
    },
  };
}
