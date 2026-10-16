import { describe, expect, it } from "vitest";

import { TrustProxyConfigError, resolveTrustProxy } from "../src/trust-proxy";

describe("resolveTrustProxy", () => {
  it("默认 / 空 / loopback", () => {
    expect(resolveTrustProxy(undefined)).toEqual(["loopback"]);
    expect(resolveTrustProxy("loopback")).toEqual(["loopback"]);
    expect(resolveTrustProxy("  LoopBack ")).toEqual(["loopback"]);
  });
  it("off / false / 空串 = 关闭", () => {
    for (const v of ["off", "false", "", "  ", "none", "0"]) expect(resolveTrustProxy(v)).toBe(false);
  });
  it("列表：关键字 + IP + 网段", () => {
    expect(resolveTrustProxy("loopback, 10.0.0.0/8,2001:db8::/32 ,203.0.113.5")).toEqual([
      "loopback", "10.0.0.0/8", "2001:db8::/32", "203.0.113.5",
    ]);
  });
  it("true / 1 / * / all 拒绝并给清晰报错", () => {
    for (const v of ["true", "TRUE", "1", "*", "all", "yes"]) {
      expect(() => resolveTrustProxy(v)).toThrow(TrustProxyConfigError);
      expect(() => resolveTrustProxy(v)).toThrow(/信任任何来源/);
    }
  });
  it("看不懂的写法拒绝", () => {
    for (const v of ["loopback,,", "10.0.0.0/33", "300.1.1.1", "foo", "10.0.0.0/8/1", "loopback;off"]) {
      expect(() => resolveTrustProxy(v), v).toThrow(TrustProxyConfigError);
    }
  });
});
