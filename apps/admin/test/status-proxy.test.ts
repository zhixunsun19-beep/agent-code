import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import handler from "../src/pages/api/agents/status";

/**
 * 状态接口转发（真实 IP）的测试。
 * apps/web、apps/admin、apps/personal 三处的本文件内容完全一致（有测试比对），各测各自那份 status.ts。
 */
type Sent = { status?: number; body?: unknown; headers: Record<string, string> };

function run(opts: { method?: string; query?: Record<string, string | string[]>; headers?: Record<string, string | string[]>; remote?: string }) {
  const sent: Sent = { headers: {} };
  const res = {
    setHeader(k: string, v: string) {
      sent.headers[k.toLowerCase()] = v;
      return res;
    },
    status(code: number) {
      sent.status = code;
      return res;
    },
    json(b: unknown) {
      sent.body = b;
      return res;
    },
    send(b: unknown) {
      sent.body = b;
      return res;
    },
  };
  const req = {
    method: opts.method ?? "GET",
    query: opts.query ?? { ids: "a" },
    headers: opts.headers ?? {},
    socket: { remoteAddress: opts.remote ?? "10.1.1.1" },
  };
  return handler(req as never, res as never).then(() => sent);
}

const okResponse = (status = 200, headers: Record<string, string> = {}, body = '{"statuses":[]}') => ({
  status,
  headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
  text: async () => body,
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.FORWARD_CLIENT_IP_CHAIN;
});

describe("状态接口转发（真实 IP）", () => {
  it("丢掉浏览器自带的 X-Forwarded-For，换成真实对端地址", async () => {
    const f = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal("fetch", f);
    const sent = await run({ headers: { "x-forwarded-for": "1.2.3.4, 5.6.7.8" }, remote: "203.0.113.5" });
    expect(sent.status).toBe(200);
    expect(f.mock.calls[0]![1].headers["x-forwarded-for"]).toBe("203.0.113.5");
    expect(String(f.mock.calls[0]![0])).toContain("/api/agents/status?ids=a");
  });

  it("FORWARD_CLIENT_IP_CHAIN=1：保留上游链并在右边追加对端地址", async () => {
    process.env.FORWARD_CLIENT_IP_CHAIN = "1";
    const f = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal("fetch", f);
    await run({ headers: { "x-forwarded-for": "198.51.100.9" }, remote: "10.0.0.7" });
    expect(f.mock.calls[0]![1].headers["x-forwarded-for"]).toBe("198.51.100.9, 10.0.0.7");
  });

  it("只转发 X-Forwarded-For：cookie / authorization / host / x-real-ip / forwarded 一个都不带给 API", async () => {
    const f = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal("fetch", f);
    await run({
      headers: {
        cookie: "session=secret",
        authorization: "Bearer top-secret",
        host: "evil.example",
        "x-real-ip": "6.6.6.6",
        forwarded: "for=7.7.7.7;host=evil",
        "x-forwarded-for": "8.8.8.8",
        "x-forwarded-host": "evil.example",
      },
      remote: "203.0.113.5",
    });
    expect(f.mock.calls[0]![1].headers).toStrictEqual({ "x-forwarded-for": "203.0.113.5" });
  });

  it("只允许 GET、必须有 ids；上游连不上回 502", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    expect((await run({ method: "POST" })).status).toBe(405);
    expect((await run({ query: {} })).status).toBe(400);
    expect((await run({})).status).toBe(502);
  });

  it("响应带 cache-control: no-store（包括错误响应）", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse()));
    expect((await run({})).headers["cache-control"]).toBe("no-store");
    expect((await run({ method: "POST" })).headers["cache-control"]).toBe("no-store");
    expect((await run({ query: {} })).headers["cache-control"]).toBe("no-store");
  });

  it("ids 是数组：合并成一个逗号分隔的 ids", async () => {
    const f = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal("fetch", f);
    await run({ query: { ids: ["a", "b"] } });
    const url = new URL(String(f.mock.calls[0]![0]));
    expect(url.searchParams.getAll("ids")).toEqual(["a,b"]);
  });

  it("ids 里夹带 &x=1 或 /../：只出现一个 ids 参数，路径不变，不多出别的参数", async () => {
    const f = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal("fetch", f);
    for (const evil of ["a&x=1", "a&ids=b", "../../admin/orders", "a/../b", "a#frag", "a?y=2"]) {
      f.mockClear();
      await run({ query: { ids: evil } });
      const url = new URL(String(f.mock.calls[0]![0]));
      expect(url.pathname).toBe("/api/agents/status");
      expect([...url.searchParams.keys()]).toEqual(["ids"]);
      expect(url.searchParams.getAll("ids")).toEqual([evil]);
      expect(url.hash).toBe("");
    }
  });

  it("ids 太多或太长 → 400 too_many_ids，且不请求上游", async () => {
    const f = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal("fetch", f);
    const ok = Array.from({ length: 50 }, (_, i) => `id${i}`).join(",");
    expect((await run({ query: { ids: ok } })).status).toBe(200);
    f.mockClear();
    const tooMany = Array.from({ length: 51 }, (_, i) => `id${i}`).join(",");
    const a = await run({ query: { ids: tooMany } });
    expect(a.status).toBe(400);
    expect(a.body).toEqual({ error: "too_many_ids" });
    const tooLong = await run({ query: { ids: "x".repeat(4097) } });
    expect(tooLong.status).toBe(400);
    const arrayLong = await run({ query: { ids: ["x".repeat(3000), "y".repeat(3000)] } });
    expect(arrayLong.status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });

  it("ids 长度按编码后算：「中」×2000 → 400，不请求上游；坏的代理对字符不崩", async () => {
    const f = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal("fetch", f);
    const cn = await run({ query: { ids: "中".repeat(2000) } });
    expect(cn.status).toBe(400);
    expect(cn.body).toEqual({ error: "too_many_ids" });
    // 400 个字符的中文编码后 3600，仍在上限内
    expect((await run({ query: { ids: "中".repeat(400) } })).status).toBe(200);
    f.mockClear();
    expect((await run({ query: { ids: "\ud800" } })).status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });

  it("ids 编码后恰好 4096 通过，4097 返回 400", async () => {
    const f = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal("fetch", f);
    expect(encodeURIComponent("a".repeat(4096)).length).toBe(4096);
    expect((await run({ query: { ids: "a".repeat(4096) } })).status).toBe(200);
    expect((await run({ query: { ids: "a".repeat(4097) } })).status).toBe(400);
    // 带编码的：1 个「中」= 9 个字符；454 个 = 4086，加 10 个 a = 4096 恰好；再加 1 个 a = 4097
    const exact = "中".repeat(454) + "a".repeat(10);
    expect(encodeURIComponent(exact).length).toBe(4096);
    expect((await run({ query: { ids: exact } })).status).toBe(200);
    f.mockClear();
    const over = await run({ query: { ids: exact + "a" } });
    expect(over.status).toBe(400);
    expect(over.body).toEqual({ error: "too_many_ids" });
    expect(f).not.toHaveBeenCalled();
  });

  it("空项：先 split 再过滤；过滤后为空 → 400；a,,b 只把 a、b 带去上游", async () => {
    const f = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal("fetch", f);
    for (const ids of [",", ",,,", ["", ""], [","], ""] as Array<string | string[]>) {
      const sent = await run({ query: { ids } });
      expect(sent.status, JSON.stringify(ids)).toBe(400);
      expect(sent.body).toEqual({ error: "invalid_request" });
    }
    expect(f).not.toHaveBeenCalled();
    expect((await run({ query: { ids: "a,,b" } })).status).toBe(200);
    expect(new URL(String(f.mock.calls[0]![0])).searchParams.getAll("ids")).toEqual(["a,b"]);
    f.mockClear();
    await run({ query: { ids: ["a,", ",b"] } });
    expect(new URL(String(f.mock.calls[0]![0])).searchParams.getAll("ids")).toEqual(["a,b"]);
  });

  it("fetch 带 redirect: manual 和 abort signal", async () => {
    const f = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal("fetch", f);
    await run({});
    expect(f.mock.calls[0]![1].redirect).toBe("manual");
    expect(f.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal);
  });

  it("8 秒超时 → 504（不是 502）", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(
        (_u: unknown, init: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
          }),
      ),
    );
    const pending = run({});
    let done = false;
    void pending.then(() => (done = true));
    await vi.advanceTimersByTimeAsync(7999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    const sent = await pending;
    expect(sent.status).toBe(504);
    expect(sent.body).toEqual({ error: "gateway_timeout" });
  });

  it("上游 429 / 500 状态码原样透传，429 的 Retry-After 一起带上", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse(429, { "retry-after": "42" }, '{"error":"rate_limited"}')));
    const limited = await run({});
    expect(limited.status).toBe(429);
    expect(limited.headers["retry-after"]).toBe("42");
    expect(limited.body).toBe('{"error":"rate_limited"}');

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse(500, { "retry-after": "9" }, '{"error":"internal_error"}')));
    const boom = await run({});
    expect(boom.status).toBe(500);
    expect(boom.headers["retry-after"]).toBeUndefined();

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse(429, {}, "{}")));
    expect((await run({})).headers["retry-after"]).toBeUndefined();
  });

  it("web / admin / personal 三份转发文件和三份测试都完全一致", () => {
    const read = (app: string, rel: string) => readFileSync(path.resolve(__dirname, `../../${app}/${rel}`), "utf8");
    for (const app of ["web", "personal"]) {
      expect(read(app, "src/pages/api/agents/status.ts")).toBe(read("admin", "src/pages/api/agents/status.ts"));
      expect(read(app, "test/status-proxy.test.ts")).toBe(read("admin", "test/status-proxy.test.ts"));
    }
  });
});
