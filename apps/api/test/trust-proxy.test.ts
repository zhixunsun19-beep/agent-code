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
  it("前缀为 0 的网段（等于信任所有来源）拒绝", () => {
    for (const v of ["0.0.0.0/0", "::/0", "loopback,0.0.0.0/0", "10.0.0.0/8,::/0", "1.2.3.4/0"]) {
      expect(() => resolveTrustProxy(v), v).toThrow(TrustProxyConfigError);
      expect(() => resolveTrustProxy(v), v).toThrow(/信任任何来源/);
    }
    expect(resolveTrustProxy("10.0.0.0/8")).toEqual(["10.0.0.0/8"]);
    expect(resolveTrustProxy("0.0.0.0/1")).toEqual(["0.0.0.0/1"]);
  });
  it("IPv4 映射写法 / 拆开写的 / 各种写法的「全部地址」都拒绝", () => {
    const all = [
      "::ffff:0.0.0.0/96",
      "::ffff:0:0/96",
      "::FFFF:0.0.0.0/96",
      "::ffff:0.0.0.0/80",
      "0.0.0.0/1,128.0.0.0/1",
      "128.0.0.0/1, 0.0.0.0/1",
      "loopback,0.0.0.0/2,64.0.0.0/2,128.0.0.0/1",
      "::ffff:0.0.0.0/97,::ffff:128.0.0.0/97",
      "::/1,8000::/1",
      "0.0.0.0/00",
      "  0.0.0.0/0  ",
      "::/0",
      " ::/0 ",
      "0.0.0.0/0,10.0.0.0/8",
      "0.0.0.0/2,64.0.0.0/2,128.0.0.0/2,192.0.0.0/2",
    ];
    for (const v of all) {
      expect(() => resolveTrustProxy(v), v).toThrow(TrustProxyConfigError);
      expect(() => resolveTrustProxy(v), v).toThrow(/信任任何来源/);
    }
  });
  it("写法不规范的也拒绝（不会悄悄当成别的东西）", () => {
    for (const v of ["::/0000", "0/0", "0.0.0.0/0/0", "::ffff:0.0.0.0/", "::/", "/0", "::ffff:0.0.0.0/129"]) {
      expect(() => resolveTrustProxy(v), v).toThrow(TrustProxyConfigError);
    }
  });
  it("没覆盖全部的拆分 / 映射写法照常通过（含大小写、前后空格）", () => {
    expect(resolveTrustProxy("0.0.0.0/1")).toEqual(["0.0.0.0/1"]);
    expect(resolveTrustProxy(" 0.0.0.0/1 , 128.0.0.0/2 ")).toEqual(["0.0.0.0/1", "128.0.0.0/2"]);
    expect(resolveTrustProxy("::FFFF:10.0.0.0/104")).toEqual(["::ffff:10.0.0.0/104"]);
    expect(resolveTrustProxy("::ffff:127.0.0.1")).toEqual(["::ffff:127.0.0.1"]);
    expect(resolveTrustProxy("10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fd00::/8")).toHaveLength(4);
  });
  it("带 zone id 的链路本地地址、十六进制写法的 IPv4 映射地址：明确放行", () => {
    expect(resolveTrustProxy("fe80::1%eth0")).toEqual(["fe80::1%eth0"]);
    expect(resolveTrustProxy("loopback,fe80::1%eth0")).toEqual(["loopback", "fe80::1%eth0"]);
    expect(resolveTrustProxy("::ffff:7f00:1")).toEqual(["::ffff:7f00:1"]);
    expect(resolveTrustProxy("::ffff:7f00:1/128")).toEqual(["::ffff:7f00:1/128"]);
  });
  it("看不懂的写法拒绝", () => {
    for (const v of ["loopback,,", "10.0.0.0/33", "300.1.1.1", "foo", "10.0.0.0/8/1", "loopback;off"]) {
      expect(() => resolveTrustProxy(v), v).toThrow(TrustProxyConfigError);
    }
  });
});
