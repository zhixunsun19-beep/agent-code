import { ModelError } from "./errors";
import type { ChatMessage, ChatModel, ChatRequest, ChatResult } from "./types";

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
};

const DEFAULT_TIMEOUT_MS = 30000;

/** 对方返回里我们只取这一点 */
type ChatCompletionPayload = {
  choices?: Array<{ message?: { content?: unknown } }>;
};

/**
 * OpenAI 兼容接口的真模型实现。
 *
 * 创建时**不发任何请求**。请求体只放标准字段（model / messages / stream），
 * 不放 tools、temperature、max_tokens、thinking 之类厂商标配或私有字段 ——
 * 这样换一家「OpenAI 兼容」的服务只改配置，不改代码。
 */
export function createOpenAICompatibleChatModel(
  options: OpenAICompatibleOptions,
): ChatModel {
  // key 只活在这个闭包里，不做成对象属性 —— JSON.stringify(model)、打日志都带不出去
  const { apiKey, modelName } = options;

  const url = `${options.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const doFetch: FetchLike = options.fetch ?? (globalThis.fetch as FetchLike);

  return {
    provider: "openai_compatible",
    modelName,

    async chat(request: ChatRequest): Promise<ChatResult> {
      const messages: Array<{ role: string; content: string }> = [
        { role: "system", content: request.system },
        ...request.history.map((item: ChatMessage) => ({
          role: item.role,
          content: item.content,
        })),
        { role: "user", content: request.message },
      ];

      const body = JSON.stringify({ model: modelName, messages, stream: false });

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
          body,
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

      // 思考型模型可能另外返回 reasoning_content，忽略它，只取 content
      const content = payload?.choices?.[0]?.message?.content;

      if (typeof content !== "string" || content.trim() === "") {
        throw new ModelError("模型返回的内容无法解析", "bad_response");
      }

      return { content: content.trim(), model: modelName };
    },
  };
}
