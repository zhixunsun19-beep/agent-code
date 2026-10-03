/**
 * 两种错误的 message 都用我们自己写的固定中文。
 * **绝不拼进 key、请求头、或对方返回的原始内容** —— 错误会进日志，也可能被回给前端。
 */

export type ModelErrorKind = "timeout" | "http" | "network" | "bad_response";

/** 配置不对（缺值、取值不认识）。只出现变量名，不出现变量的值 */
export class ModelConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelConfigError";
  }
}

/** 调用模型失败 */
export class ModelError extends Error {
  readonly kind: ModelErrorKind;
  /** 对方的 HTTP 状态码，只有 kind === "http" 时有 */
  readonly status?: number;

  constructor(message: string, kind: ModelErrorKind, status?: number) {
    super(message);
    this.name = "ModelError";
    this.kind = kind;
    this.status = status;
  }
}
