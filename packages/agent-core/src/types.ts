/** 历史和本次消息只有这两种角色；system 单独放在 ChatRequest.system 里 */
export type ChatMessage = { role: "user" | "assistant"; content: string };

/** 给模型看的工具说明（由工具登记表生成，不手写） */
export type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

/** 模型申请调用的工具。name、arguments 都是模型给的原样内容，不可信 */
export type ToolCall = { id: string; name: string; arguments: string };

/** 交回给模型的一条工具结果 */
export type ToolResult = { toolCallId: string; content: string };

/**
 * 同一条顾客消息里的一轮工具来回：
 * 模型那条申请 + 我们交回的结果（顺序和 toolCalls 一一对应）。
 */
export type ToolRound = {
  /** 模型那条消息的文字，没有就是 "" */
  assistantContent: string;
  toolCalls: ToolCall[];
  /** 模型返回过非空 reasoning_content 才有；原样带回，不存库、不打日志 */
  reasoningContent?: string;
  results: ToolResult[];
};

export type ChatRequest = {
  /** 系统提示（餐厅上下文 + 规则） */
  system: string;
  /** 之前的对话，按时间从旧到新 */
  history: ChatMessage[];
  /** 顾客这次说的话 */
  message: string;
  /** 本次请求有工具可用时才传；没有工具就不出现这个字段 */
  tools?: ToolDefinition[];
  /** 本条顾客消息里已经发生的工具来回，按顺序 */
  toolRounds?: ToolRound[];
};

export type ChatResult = {
  /** 有 toolCalls 时可以是 ""；没有 toolCalls 时一定是非空字符串 */
  content: string;
  /** 用的哪个模型（存进 messages.model） */
  model: string;
  /** 非空数组 = 模型想调工具 */
  toolCalls?: ToolCall[];
  /** 模型返回过非空 reasoning_content 才有 */
  reasoningContent?: string;
};

export type ModelProvider = "fake" | "openai_compatible";

export interface ChatModel {
  readonly provider: ModelProvider;
  readonly modelName: string;
  chat(request: ChatRequest): Promise<ChatResult>;
}
