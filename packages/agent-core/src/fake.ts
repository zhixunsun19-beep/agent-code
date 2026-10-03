import type { ChatModel, ChatRequest, ChatResult } from "./types";

export const FAKE_MODEL_NAME = "fake";
export const FAKE_REPLY_PREFIX = "【测试模型】收到：";

/** 假模型除了 ChatModel 之外，还留档它收到的请求，测试用它检查上下文有没有传进去 */
export type FakeChatModel = ChatModel & { readonly calls: ChatRequest[] };

/**
 * 不联网、不花钱的假模型：回答固定，model 恒为 "fake"。
 *
 * 每次调用把请求**深拷贝**一份留档 —— 调用方之后改原对象时，留档那份不会跟着变。
 * 每个测试文件各自 createFakeChatModel() 一个新的，互不影响。
 */
export function createFakeChatModel(): FakeChatModel {
  const calls: ChatRequest[] = [];

  return {
    provider: "fake",
    modelName: FAKE_MODEL_NAME,
    calls,

    async chat(request: ChatRequest): Promise<ChatResult> {
      calls.push(structuredClone(request));

      return {
        content: `${FAKE_REPLY_PREFIX}${request.message}`,
        model: FAKE_MODEL_NAME,
      };
    },
  };
}
