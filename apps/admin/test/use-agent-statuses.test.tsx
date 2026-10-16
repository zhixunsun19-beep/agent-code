import { readFileSync } from "node:fs";
import path from "node:path";

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAgentStatuses } from "../src/lib/useAgentStatuses";

function setVisibility(value: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => value });
  document.dispatchEvent(new Event("visibilitychange"));
}

let state = "idle";
let fail = false;
const fetchMock = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  state = "idle";
  fail = false;
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string) => {
    if (fail) throw new Error("net");
    const ids = new URL(url, "http://x").searchParams.get("ids")!.split(",");
    return { ok: true, status: 200, json: async () => ({ statuses: ids.map((id) => ({ agent_id: id, state })) }) };
  });
  vi.stubGlobal("fetch", fetchMock);
  setVisibility("visible");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe("useAgentStatuses", () => {
  it("一个请求拿全部 id；每 5 秒再问一次；no-store", async () => {
    const { result } = renderHook(() => useAgentStatuses(["a", "b", "c"]));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toContain("ids=a,b,c");
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ cache: "no-store" });
    expect(result.current).toEqual({ a: "idle", b: "idle", c: "idle" });

    state = "thinking";
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.a).toBe("thinking");
  });

  it("页面不可见不发请求；回到可见立刻问一次", async () => {
    renderHook(() => useAgentStatuses(["a"]));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    setVisibility("hidden");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    setVisibility("visible");
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("请求失败保持上一次状态；卸载后不再请求", async () => {
    state = "speaking";
    const { result, unmount } = renderHook(() => useAgentStatuses(["a"]));
    await flush();
    expect(result.current.a).toBe("speaking");
    fail = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(result.current.a).toBe("speaking");
    unmount();
    const calls = fetchMock.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  it("上一轮还没返回就跳过：慢请求期间不叠加新请求", async () => {
    let release: () => void = () => undefined;
    fetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true, status: 200, json: async () => ({ statuses: [{ agent_id: "a", state: "idle" }] }) });
        }),
    );
    renderHook(() => useAgentStatuses(["a"]));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      release();
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("没有 id 不请求；超过 50 个分批", async () => {
    renderHook(() => useAgentStatuses([]));
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    const many = Array.from({ length: 120 }, (_, i) => `id${i}`);
    renderHook(() => useAgentStatuses(many));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("admin 与 personal 两份 hook 完全一致", () => {
    const a = readFileSync(path.resolve(__dirname, "../src/lib/useAgentStatuses.ts"), "utf8");
    const b = readFileSync(path.resolve(__dirname, "../../personal/src/lib/useAgentStatuses.ts"), "utf8");
    expect(b).toBe(a);
  });
});
