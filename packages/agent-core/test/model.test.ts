import { describe, expect, it } from "vitest";

import {
  FAKE_REPLY_PREFIX,
  MODEL_API_KEY_PLACEHOLDER,
  ModelConfigError,
  ModelError,
  createChatModelFromEnv,
  createFakeChatModel,
  createOpenAICompatibleChatModel,
  type FetchLike,
} from "../src/index";

/** 一个只在本文件里用的假 key。测试会反复断言它不泄漏。 */
const SECRET_KEY = "sk-test-DO-NOT-LEAK-123";

type RecordedCall = {
  url: string;
  init: {
    method: "POST";
    headers: Record<string, string>;
    body: string;
    signal: AbortSignal;
  };
};

/** 记录调用参数的假 fetch */
function recordingFetch(reply: { ok: boolean; status: number; body: string }): {
  fetch: FetchLike;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];

  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });

    return {
      ok: reply.ok,
      status: reply.status,
      text: async () => reply.body,
    };
  };

  return { fetch: fetchImpl, calls };
}

function captureError(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    return error as Error;
  }

  throw new Error("预期抛错，但没有抛");
}

async function captureRejection(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run();
  } catch (error) {
    return error as Error;
  }

  throw new Error("预期抛错，但没有抛");
}

const completeEnv = {
  MODEL_PROVIDER: "openai_compatible",
  MODEL_BASE_URL: "http://model.test/v1",
  MODEL_NAME: "test-model",
  MODEL_API_KEY: SECRET_KEY,
};

describe("按环境变量选实现", () => {
  it("MODEL_PROVIDER 是 fake、或整个没设 → 都用假模型", () => {
    expect(createChatModelFromEnv({ MODEL_PROVIDER: "fake" }).provider).toBe("fake");
    expect(createChatModelFromEnv({}).provider).toBe("fake");
  });

  it("openai_compatible → 真模型，且创建时不发任何请求", () => {
    const { fetch, calls } = recordingFetch({ ok: true, status: 200, body: "{}" });

    const model = createChatModelFromEnv(completeEnv, { fetch });

    expect(model.provider).toBe("openai_compatible");
    expect(model.modelName).toBe("test-model");
    expect(calls).toHaveLength(0);
  });
});

describe("配置校验（消息里只出现变量名，不出现值）", () => {
  it("缺 key：没给 / 空 / 全是空格 / 还是占位值 → 都提到 MODEL_API_KEY", () => {
    for (const apiKey of [undefined, "", "   ", MODEL_API_KEY_PLACEHOLDER]) {
      const error = captureError(() =>
        createChatModelFromEnv({ ...completeEnv, MODEL_API_KEY: apiKey }),
      );

      expect(error).toBeInstanceOf(ModelConfigError);
      expect(error.message).toContain("MODEL_API_KEY");
    }
  });

  it("缺 MODEL_BASE_URL 或 MODEL_NAME → 提到变量名，且不含传进去的 key 值", () => {
    const missingBaseUrl = captureError(() =>
      createChatModelFromEnv({
        MODEL_PROVIDER: "openai_compatible",
        MODEL_NAME: "test-model",
        MODEL_API_KEY: SECRET_KEY,
      }),
    );

    expect(missingBaseUrl).toBeInstanceOf(ModelConfigError);
    expect(missingBaseUrl.message).toContain("MODEL_BASE_URL");
    expect(missingBaseUrl.message).not.toContain(SECRET_KEY);

    const missingName = captureError(() =>
      createChatModelFromEnv({
        MODEL_PROVIDER: "openai_compatible",
        MODEL_BASE_URL: "http://model.test/v1",
        MODEL_API_KEY: SECRET_KEY,
      }),
    );

    expect(missingName.message).toContain("MODEL_NAME");
    expect(missingName.message).not.toContain(SECRET_KEY);
  });

  it("地址协议不对 / 已经带了 /chat/completions / provider 不认识 / 超时不是正整数 → 都报错", () => {
    expect(() => createChatModelFromEnv({ ...completeEnv, MODEL_BASE_URL: "ftp://x" })).toThrow(
      ModelConfigError,
    );

    const withPath = captureError(() =>
      createChatModelFromEnv({
        ...completeEnv,
        MODEL_BASE_URL: "https://api.test/v1/chat/completions",
      }),
    );
    expect(withPath.message).toContain("chat/completions");

    const badProvider = captureError(() => createChatModelFromEnv({ MODEL_PROVIDER: "mimo" }));
    expect(badProvider.message).toContain("fake");
    expect(badProvider.message).toContain("openai_compatible");

    expect(() =>
      createChatModelFromEnv({ ...completeEnv, MODEL_TIMEOUT_MS: "abc" }),
    ).toThrow(ModelConfigError);

    expect(() =>
      createChatModelFromEnv({ ...completeEnv, MODEL_TIMEOUT_MS: "0" }),
    ).toThrow(ModelConfigError);
  });

  it("真模型对象上、序列化结果里都看不到 key", () => {
    const model = createOpenAICompatibleChatModel({
      baseUrl: "http://model.test/v1",
      modelName: "test-model",
      apiKey: SECRET_KEY,
    });

    // JSON.stringify 对函数**返回 undefined**（不是字符串），直接丢给 toContain 会因为
    // 接收到的不是字符串/数组而抛错。两边都用 String() 兜住，函数则比它的源码。
    const reachable = [
      String(JSON.stringify(model)),
      ...Object.values(model).map((value) => String(value)),
    ].join("|");

    expect(reachable).not.toContain(SECRET_KEY);
  });
});

describe("真模型：请求与响应", () => {
  it("地址、方法、请求头、请求体都对；回答去掉首尾空格", async () => {
    const { fetch, calls } = recordingFetch({
      ok: true,
      status: 200,
      body: JSON.stringify({
        choices: [{ message: { role: "assistant", content: "  我们 22:00 关门  " } }],
      }),
    });

    const model = createOpenAICompatibleChatModel({
      // 故意带结尾斜杠，验证不会被拼成 //chat/completions
      baseUrl: "http://model.test/v1/",
      modelName: "test-model",
      apiKey: SECRET_KEY,
      fetch,
    });

    const result = await model.chat({
      system: "你是点餐助手",
      history: [
        { role: "user", content: "你好" },
        { role: "assistant", content: "你好，有什么可以帮你" },
      ],
      message: "你们几点关门",
    });

    expect(result).toEqual({ content: "我们 22:00 关门", model: "test-model" });

    expect(calls).toHaveLength(1);

    const call = calls[0];
    expect(call?.url).toBe("http://model.test/v1/chat/completions");
    expect(call?.init.method).toBe("POST");
    expect(call?.init.headers.Authorization).toBe(`Bearer ${SECRET_KEY}`);
    expect(call?.init.headers["Content-Type"]).toBe("application/json");

    const body = JSON.parse(call?.init.body ?? "{}");
    expect(body.model).toBe("test-model");
    expect(body.stream).toBe(false);
    expect(body).not.toHaveProperty("tools");
    expect(body.messages).toEqual([
      { role: "system", content: "你是点餐助手" },
      { role: "user", content: "你好" },
      { role: "assistant", content: "你好，有什么可以帮你" },
      { role: "user", content: "你们几点关门" },
    ]);
  });

  it("对方返回 500 → kind http、status 500，消息里不带对方的原始内容", async () => {
    const { fetch } = recordingFetch({ ok: false, status: 500, body: "upstream-secret-detail" });

    const model = createOpenAICompatibleChatModel({
      baseUrl: "http://model.test/v1",
      modelName: "test-model",
      apiKey: SECRET_KEY,
      fetch,
    });

    const error = await captureRejection(() =>
      model.chat({ system: "s", history: [], message: "hi" }),
    );

    expect(error).toBeInstanceOf(ModelError);
    expect((error as ModelError).kind).toBe("http");
    expect((error as ModelError).status).toBe(500);
    expect(error.message).not.toContain("upstream-secret-detail");
    expect(error.message).not.toContain(SECRET_KEY);
  });

  it("超时 → kind timeout，用例很快结束", async () => {
    const started = Date.now();

    // 只在 abort 时才 reject，用来模拟"对方一直不回"
    const fetchImpl: FetchLike = (_url, init) =>
      new Promise<never>((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new Error("aborted")));
      });

    const model = createOpenAICompatibleChatModel({
      baseUrl: "http://model.test/v1",
      modelName: "test-model",
      apiKey: SECRET_KEY,
      timeoutMs: 50,
      fetch: fetchImpl,
    });

    const error = await captureRejection(() =>
      model.chat({ system: "s", history: [], message: "hi" }),
    );

    expect(error).toBeInstanceOf(ModelError);
    expect((error as ModelError).kind).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("fetch 直接 reject → kind network", async () => {
    const fetchImpl: FetchLike = () => Promise.reject(new Error("ECONNREFUSED"));

    const model = createOpenAICompatibleChatModel({
      baseUrl: "http://model.test/v1",
      modelName: "test-model",
      apiKey: SECRET_KEY,
      fetch: fetchImpl,
    });

    const error = await captureRejection(() =>
      model.chat({ system: "s", history: [], message: "hi" }),
    );

    expect(error).toBeInstanceOf(ModelError);
    expect((error as ModelError).kind).toBe("network");
  });

  it("解析不了 / 没有 content / content 是空白 → kind bad_response", async () => {
    const bodies = [
      "not json",
      "{}",
      JSON.stringify({ choices: [{ message: { content: "   " } }] }),
      JSON.stringify({ choices: [] }),
    ];

    for (const body of bodies) {
      const { fetch } = recordingFetch({ ok: true, status: 200, body });

      const model = createOpenAICompatibleChatModel({
        baseUrl: "http://model.test/v1",
        modelName: "test-model",
        apiKey: SECRET_KEY,
        fetch,
      });

      const error = await captureRejection(() =>
        model.chat({ system: "s", history: [], message: "hi" }),
      );

      expect(error).toBeInstanceOf(ModelError);
      expect((error as ModelError).kind).toBe("bad_response");
    }
  });
});

describe("假模型", () => {
  it("回答固定、留档完整请求、留档是深拷贝", async () => {
    const model = createFakeChatModel();

    const request = {
      system: "你是点餐助手",
      history: [{ role: "user" as const, content: "你好" }],
      message: "你好",
    };

    const result = await model.chat(request);

    expect(result).toEqual({ content: `${FAKE_REPLY_PREFIX}你好`, model: "fake" });
    expect(model.calls).toHaveLength(1);
    expect(model.calls[0]).toEqual(request);

    // 改原对象，留档那份不跟着变
    request.history.push({ role: "user", content: "后来加的" });

    expect(model.calls[0]?.history).toHaveLength(1);
  });
});
