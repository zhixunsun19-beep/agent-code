/** 历史和本次消息只有这两种角色；system 单独放在 ChatRequest.system 里 */
export type ChatMessage = { role: "user" | "assistant"; content: string };

/** C09 用：给模型看的工具说明。本卡只定义类型，不传、不实现 */
export type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

/** C09 用：模型要求调用的工具。本卡只定义类型，不解析 */
export type ToolCall = { id: string; name: string; arguments: string };

export type ChatRequest = {
  /** 系统提示（餐厅上下文 + 规则） */
  system: string;
  /** 之前的对话，按时间从旧到新 */
  history: ChatMessage[];
  /** 顾客这次说的话 */
  message: string;
  /** C09 才用；本卡的调用方永远不传 */
  tools?: ToolDefinition[];
};

export type ChatResult = {
  /** 模型的回答文字 */
  content: string;
  /** 用的哪个模型（存进 messages.model） */
  model: string;
  /** C09 才用；本卡永远不返回 */
  toolCalls?: ToolCall[];
};

export type ModelProvider = "fake" | "openai_compatible";

export interface ChatModel {
  readonly provider: ModelProvider;
  readonly modelName: string;
  chat(request: ChatRequest): Promise<ChatResult>;
}
