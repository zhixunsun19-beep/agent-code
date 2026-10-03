import type { ChatModel, ChatRequest, ChatResult, ToolCall } from "./types";

export const FAKE_MODEL_NAME = "fake";
export const FAKE_REPLY_PREFIX = "【测试模型】收到：";

/** 剧本里的一次工具申请。arguments 不写就是 "{}"；给字符串就原样发（可以故意给不合法的 JSON） */
export type FakeToolCallSpec = {
  name: string;
  arguments?: string | Record<string, unknown>;
  id?: string;
};

/** 剧本的一步：申请工具、或者直接回答 */
export type FakeStep =
  | { toolCalls: FakeToolCallSpec[]; content?: string }
  | { content: string };

/** 假模型除了 ChatModel 之外，还留档它收到的请求、并且能「演」工具申请 */
export type FakeChatModel = ChatModel & {
  readonly calls: ChatRequest[];
  /** 换掉待演的剧本（不是追加）。传 [] 等于清空 */
  script(steps: FakeStep[]): void;
  /** 剧本里还剩几步没演 */
  readonly pendingSteps: number;
};

/**
 * 不联网、不花钱的假模型。
 *
 * 有剧本时按剧本演（可以演工具申请）；剧本演完了就回 C08 的固定回答，
 * 所以老的、不调工具的测试不用改。
 *
 * 每次调用把请求**深拷贝**一份留档 —— 调用方之后改原对象时，留档那份不会跟着变。
 * 每个测试文件各自 createFakeChatModel() 一个新的，互不影响。
 */
export function createFakeChatModel(): FakeChatModel {
  const calls: ChatRequest[] = [];
  let steps: FakeStep[] = [];
  let counter = 0;

  function nextToolCallId(): string {
    counter += 1;
    return `fake_call_${counter}`;
  }

  return {
    provider: "fake",
    modelName: FAKE_MODEL_NAME,
    calls,

    get pendingSteps(): number {
      return steps.length;
    },

    script(next: FakeStep[]): void {
      steps = [...next];
    },

    async chat(request: ChatRequest): Promise<ChatResult> {
      calls.push(structuredClone(request));

      const step = steps.shift();

      // 剧本演完了：回到固定回答
      if (!step) {
        return {
          content: `${FAKE_REPLY_PREFIX}${request.message}`,
          model: FAKE_MODEL_NAME,
        };
      }

      if ("toolCalls" in step) {
        const toolCalls: ToolCall[] = step.toolCalls.map((spec) => ({
          id: spec.id ?? nextToolCallId(),
          name: spec.name,
          arguments:
            spec.arguments === undefined
              ? "{}"
              : typeof spec.arguments === "string"
                ? spec.arguments
                : JSON.stringify(spec.arguments),
        }));

        return { content: step.content ?? "", model: FAKE_MODEL_NAME, toolCalls };
      }

      return { content: step.content, model: FAKE_MODEL_NAME };
    },
  };
}
