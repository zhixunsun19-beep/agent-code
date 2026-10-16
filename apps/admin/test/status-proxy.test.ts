import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import handler from "../src/pages/api/agents/status";

function run(opts: { method?: string; query?: Record<string, string | string[]>; headers?: Record<string, string>; remote?: string }) {
  const sent: { status?: number; body?: unknown; headers: Record<string, string> } = { headers: {} };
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

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.FORWARD_CLIENT_IP_CHAIN;
});

describe("状态接口转发（真实 IP）", () => {
  it("丢掉浏览器自带的 X-Forwarded-For，换成真实对端地址", async () => {
    const f = vi.fn().mockResolvedValue({ status: 200, text: async () => '{"statuses":[]}' });
    vi.stubGlobal("fetch", f);
    const sent = await run({ headers: { "x-forwarded-for": "1.2.3.4, 5.6.7.8" }, remote: "203.0.113.5" });
    expect(sent.status).toBe(200);
    expect(f.mock.calls[0]![1].headers["x-forwarded-for"]).toBe("203.0.113.5");
    expect(String(f.mock.calls[0]![0])).toContain("/api/agents/status?ids=a");
  });

  it("FORWARD_CLIENT_IP_CHAIN=1：保留上游链并在右边追加对端地址", async () => {
    process.env.FORWARD_CLIENT_IP_CHAIN = "1";
    const f = vi.fn().mockResolvedValue({ status: 200, text: async () => "{}" });
    vi.stubGlobal("fetch", f);
    await run({ headers: { "x-forwarded-for": "198.51.100.9" }, remote: "10.0.0.7" });
    expect(f.mock.calls[0]![1].headers["x-forwarded-for"]).toBe("198.51.100.9, 10.0.0.7");
  });

  it("只允许 GET、必须有 ids；上游挂了回 502", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    expect((await run({ method: "POST" })).status).toBe(405);
    expect((await run({ query: {} })).status).toBe(400);
    expect((await run({})).status).toBe(502);
  });

  it("web / admin / personal 三份转发文件完全一致", () => {
    const read = (app: string) => readFileSync(path.resolve(__dirname, `../../${app}/src/pages/api/agents/status.ts`), "utf8");
    expect(read("web")).toBe(read("admin"));
    expect(read("personal")).toBe(read("admin"));
  });
});
