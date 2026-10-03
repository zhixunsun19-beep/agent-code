import type { ToolCall, ToolDefinition } from "@agent-code/agent-core";
import Ajv from "ajv";

/**
 * 服务端按 sessionId 从数据库查出来塞进去的上下文。
 *
 * 餐厅**只能来自这里**，永远不从模型参数里取 —— 模型的参数由 Ajv 校验，
 * 多传一个 restaurant_id 就直接拒绝了。
 */
export type ToolContext = { sessionId: string; restaurantId: string; tableId: string | null };

/** 打回时附带给模型的原因细节。不能有 error 这个键（会被 error 覆盖） */
export type ToolRejectDetails = Record<string, unknown>;

/** 工具执行函数的结果：成功、查不到、规则不通过，或 schema 表达不了的参数错。抛错由框架兜成 error */
export type ToolOutcome =
  | { kind: "ok"; data: unknown }
  | { kind: "not_found"; errorCode: string; details?: ToolRejectDetails }
  /** 规则不通过（忌口、超预算……）→ status rejected_rule */
  | { kind: "rejected_rule"; errorCode: string; details?: ToolRejectDetails }
  /** JSON Schema 表达不了的参数错误（比如重复 id）→ status rejected_bad_args、errorCode 固定 invalid_arguments */
  | { kind: "bad_args"; details?: ToolRejectDetails };

export type ToolSpec = {
  name: string;
  /** 给模型看的说明（中文） */
  description: string;
  /** 参数规则：既发给模型，也用来校验，只有这一份 */
  inputSchema: Record<string, unknown>;
  execute(args: Record<string, unknown>, context: ToolContext): Promise<ToolOutcome>;
};

export type ToolCallStatus =
  | "ok"
  | "rejected_not_allowed"
  | "rejected_bad_args"
  | "rejected_limit"
  | "not_found"
  | "error"
  | "rejected_rule";

/** 写进 tool_calls 表的一条记录 */
export type ToolCallRecord = {
  sessionId: string;
  /** 模型申请的名字原样（超过 200 字只留前 200 字） */
  toolName: string;
  /** 能解析成 JSON 就存解析结果；解析不了就存原始字符串（超过 2000 字只留前 2000 字） */
  arguments: unknown;
  status: ToolCallStatus;
  errorCode: string | null;
  /** 真正执行了才有 */
  durationMs: number | null;
  /**
   * 交回模型的内容（解析后的值），永远等于 JSON.parse(content)。
   * 必填，保证每条路径都想到它。
   */
  output: unknown;
};

export type ToolCallLogger = (record: ToolCallRecord) => Promise<void>;

/** 处理完一次申请的结果：content 是要交回模型的字符串 */
export type ToolRunResult = { status: ToolCallStatus; errorCode: string | null; content: string };

export type ToolRegistry = {
  /** 发给模型的工具列表，只从登记表生成 */
  definitions(): ToolDefinition[];
  /** 检查 + 执行 + 写日志，一步到位 */
  run(call: ToolCall, context: ToolContext, log: ToolCallLogger): Promise<ToolRunResult>;
  /** 超过次数限制时用：不执行，只记成 rejected_limit */
  reject(
    call: ToolCall,
    context: ToolContext,
    log: ToolCallLogger,
    errorCode: "tool_round_limit" | "too_many_tool_calls",
  ): Promise<ToolRunResult>;
};

const TOOL_NAME_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_TOOL_NAME_LENGTH = 200;
const MAX_ARGUMENTS_LENGTH = 2000;

/** 落库前截断，避免模型传进来的超长内容把日志表撑爆 */
function truncate(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

/**
 * 日志里记的 arguments：
 * 空串当作 `{}`；能解析成 JSON 就存解析结果；解析不了就存原始字符串（截断）。
 */
function toRecordArguments(raw: string): unknown {
  const trimmed = raw.trim();

  if (trimmed === "") {
    return {};
  }

  try {
    return JSON.parse(trimmed);
  } catch {
    return truncate(raw, MAX_ARGUMENTS_LENGTH);
  }
}

/** 打回的载荷：`error` 放第一个键；没有 details 时就是 `{ "error": "..." }`，和 C09 一个字节都不变 */
function rejectPayload(errorCode: string, details?: ToolRejectDetails): Record<string, unknown> {
  return { error: errorCode, ...(details ?? {}) };
}

/** `data` 是 undefined 时 content 是 `"null"`（和 C09 一样） */
function serializePayload(payload: unknown): string {
  const serialized = JSON.stringify(payload);
  return serialized === undefined ? "null" : serialized;
}

/** 日志里的 output = 交回模型的那份内容（undefined 记成 null，jsonb 存不下 undefined） */
function normalizeOutput(payload: unknown): unknown {
  return payload === undefined ? null : payload;
}

type CompiledValidator = (data: unknown) => boolean;

type Entry = { spec: ToolSpec; validate: CompiledValidator };

/**
 * 工具登记表 + 白名单 + 严格参数校验 + 执行 + 写日志。
 *
 * 这个包里**不碰数据库、不读环境变量、不 console.log** —— 具体工具和写日志的函数
 * 由调用方（apps/api）注入。
 *
 * 白名单就是登记表本身：内部用 Map 存，避免 `__proto__` / `constructor` 这类
 * 名字查到原型上的东西。
 */
export function createToolRegistry(specs: ToolSpec[]): ToolRegistry {
  const ajv = new Ajv({
    strict: true,
    // 不转换类型、不删多余字段、不补默认值 —— 多一个字段就是不合格
    coerceTypes: false,
    removeAdditional: false,
    useDefaults: false,
    allErrors: false,
  });

  const entries = new Map<string, Entry>();

  for (const spec of specs) {
    if (entries.has(spec.name)) {
      throw new Error(`工具名重复：${spec.name}`);
    }

    if (!TOOL_NAME_PATTERN.test(spec.name)) {
      throw new Error(`工具名不符合 ^[a-zA-Z0-9_-]{1,64}$：${spec.name}`);
    }

    const schema = spec.inputSchema as { type?: unknown; additionalProperties?: unknown };

    if (schema.type !== "object") {
      throw new Error(`工具 ${spec.name} 的 inputSchema 必须是 type: "object"`);
    }

    if (schema.additionalProperties !== false) {
      throw new Error(`工具 ${spec.name} 的 inputSchema 必须写 additionalProperties: false`);
    }

    entries.set(spec.name, { spec, validate: ajv.compile(spec.inputSchema) });
  }

  const definitionList: ToolDefinition[] = specs.map((spec) => ({
    name: spec.name,
    description: spec.description,
    inputSchema: spec.inputSchema,
  }));

  async function run(
    call: ToolCall,
    context: ToolContext,
    log: ToolCallLogger,
  ): Promise<ToolRunResult> {
    const toolName = truncate(call.name, MAX_TOOL_NAME_LENGTH);
    const recordArguments = toRecordArguments(call.arguments);

    /**
     * 每条路径的最后一步都走这里：写一次日志（await），再把交回模型的内容返回。
     * 日志写失败就让错误往外抛 —— 宁可这次回答失败，也不能出现「执行了但没记」。
     */
    async function recordAndReturn(
      status: ToolCallStatus,
      errorCode: string | null,
      payload: unknown,
      durationMs: number | null,
    ): Promise<ToolRunResult> {
      await log({
        sessionId: context.sessionId,
        toolName,
        arguments: recordArguments,
        status,
        errorCode,
        durationMs,
        output: normalizeOutput(payload),
      });

      return { status, errorCode, content: serializePayload(payload) };
    }

    const entry = entries.get(call.name);

    // 1. 白名单外：不执行
    if (!entry) {
      return recordAndReturn("rejected_not_allowed", "tool_not_allowed", rejectPayload("tool_not_allowed"), null);
    }

    // 2. 解析参数
    const trimmed = call.arguments.trim();
    let parsed: unknown;

    if (trimmed === "") {
      parsed = {};
    } else {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return recordAndReturn("rejected_bad_args", "invalid_arguments", rejectPayload("invalid_arguments"), null);
      }
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return recordAndReturn("rejected_bad_args", "invalid_arguments", rejectPayload("invalid_arguments"), null);
    }

    // 3. 严格校验：类型不对、缺字段、多出字段（比如夹带 restaurant_id）都拒绝
    if (!entry.validate(parsed)) {
      return recordAndReturn("rejected_bad_args", "invalid_arguments", rejectPayload("invalid_arguments"), null);
    }

    // 4. 执行
    const args = parsed as Record<string, unknown>;
    const started = Date.now();

    try {
      const outcome = await entry.spec.execute(args, context);
      const durationMs = Date.now() - started;

      if (outcome.kind === "ok") {
        return recordAndReturn("ok", null, outcome.data, durationMs);
      }

      if (outcome.kind === "not_found") {
        return recordAndReturn(
          "not_found",
          outcome.errorCode,
          rejectPayload(outcome.errorCode, outcome.details),
          durationMs,
        );
      }

      if (outcome.kind === "rejected_rule") {
        return recordAndReturn(
          "rejected_rule",
          outcome.errorCode,
          rejectPayload(outcome.errorCode, outcome.details),
          durationMs,
        );
      }

      // bad_args：schema 表达不了的参数错，errorCode 固定
      return recordAndReturn(
        "rejected_bad_args",
        "invalid_arguments",
        rejectPayload("invalid_arguments", outcome.details),
        durationMs,
      );
    } catch {
      // 抛出的错误信息不进 content、不进记录
      return recordAndReturn("error", "tool_failed", rejectPayload("tool_failed"), Date.now() - started);
    }
  }

  async function reject(
    call: ToolCall,
    context: ToolContext,
    log: ToolCallLogger,
    errorCode: "tool_round_limit" | "too_many_tool_calls",
  ): Promise<ToolRunResult> {
    const payload = rejectPayload(errorCode);

    await log({
      sessionId: context.sessionId,
      toolName: truncate(call.name, MAX_TOOL_NAME_LENGTH),
      arguments: toRecordArguments(call.arguments),
      status: "rejected_limit",
      errorCode,
      durationMs: null,
      output: payload,
    });

    return { status: "rejected_limit", errorCode, content: serializePayload(payload) };
  }

  return {
    definitions(): ToolDefinition[] {
      return definitionList;
    },
    run,
    reject,
  };
}
