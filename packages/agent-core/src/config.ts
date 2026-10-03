import { ModelConfigError } from "./errors";
import { createFakeChatModel } from "./fake";
import { createOpenAICompatibleChatModel, type FetchLike } from "./openai-compatible";
import type { ChatModel } from "./types";

/** 和 .env.example 里的假值一致：填了这个值等于没填 */
export const MODEL_API_KEY_PLACEHOLDER = "replace-with-your-own-key";

const DEFAULT_TIMEOUT_MS = 30000;

const MISSING_KEY_HINT =
  "请在仓库根目录的 .env 里填写 MODEL_API_KEY（真 key 只放在自己的 .env，不要提交、不要发到群里）";

function readValue(env: Record<string, string | undefined>, name: string): string {
  return (env[name] ?? "").trim();
}

/**
 * 按环境变量选一个模型实现。
 *
 * 必须**显式传 env**（index.ts 传 process.env，测试传自己拼的对象）——
 * 函数里不直接读 process.env，测试才能完全离线、不受本机 .env 影响。
 *
 * 所有错误信息里只出现变量名，**绝不出现变量的值**（尤其是 key）。
 */
export function createChatModelFromEnv(
  env: Record<string, string | undefined>,
  deps?: { fetch?: FetchLike },
): ChatModel {
  const provider = readValue(env, "MODEL_PROVIDER");

  // 没设也算 fake：老的 .env 里还没有这一行，不能因此意外联网
  if (provider === "" || provider === "fake") {
    return createFakeChatModel();
  }

  if (provider !== "openai_compatible") {
    throw new ModelConfigError("MODEL_PROVIDER 只能是 fake 或 openai_compatible");
  }

  const baseUrl = readValue(env, "MODEL_BASE_URL");
  const modelName = readValue(env, "MODEL_NAME");
  const apiKey = readValue(env, "MODEL_API_KEY");

  if (baseUrl !== "") {
    if (!/^https?:\/\//.test(baseUrl)) {
      throw new ModelConfigError("MODEL_BASE_URL 必须以 http:// 或 https:// 开头");
    }

    if (/\/chat\/completions$/.test(baseUrl)) {
      throw new ModelConfigError(
        "MODEL_BASE_URL 只填到 /v1 为止，程序会自己拼 /chat/completions",
      );
    }
  }

  const missing: string[] = [];

  if (baseUrl === "") {
    missing.push("MODEL_BASE_URL");
  }

  if (modelName === "") {
    missing.push("MODEL_NAME");
  }

  if (apiKey === "" || apiKey === MODEL_API_KEY_PLACEHOLDER) {
    missing.push("MODEL_API_KEY");
  }

  if (missing.length > 0) {
    throw new ModelConfigError(
      `缺少或未填写这些环境变量：${missing.join("、")}。${MISSING_KEY_HINT}`,
    );
  }

  let timeoutMs = DEFAULT_TIMEOUT_MS;

  const timeoutRaw = readValue(env, "MODEL_TIMEOUT_MS");

  if (timeoutRaw !== "") {
    const parsed = Number(timeoutRaw);

    if (!Number.isInteger(parsed) || parsed <= 0) {
      throw new ModelConfigError("MODEL_TIMEOUT_MS 必须是正整数（毫秒）");
    }

    timeoutMs = parsed;
  }

  // 可选：留空 = 不发任何 thinking 字段；disabled = 请求体加 `thinking: { type: "disabled" }`
  let thinking: "disabled" | undefined;

  const thinkingRaw = readValue(env, "MODEL_THINKING");

  if (thinkingRaw !== "") {
    if (thinkingRaw !== "disabled") {
      throw new ModelConfigError("MODEL_THINKING 只能留空或填 disabled");
    }

    thinking = "disabled";
  }

  return createOpenAICompatibleChatModel({
    baseUrl,
    modelName,
    apiKey,
    timeoutMs,
    thinking,
    fetch: deps?.fetch,
  });
}
