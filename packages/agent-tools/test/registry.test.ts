import { describe, expect, it } from "vitest";

import {
  createToolRegistry,
  type ToolCallRecord,
  type ToolOutcome,
  type ToolSpec,
} from "../src/index";

const ECHO_SCHEMA = {
  type: "object",
  properties: { item_id: { type: "string", minLength: 1, maxLength: 64 } },
  required: ["item_id"],
  additionalProperties: false,
};

const PING_SCHEMA = { type: "object", properties: {}, additionalProperties: false };

/** 记录所有日志的假 logger */
function makeLogger(): { records: ToolCallRecord[]; log: (r: ToolCallRecord) => Promise<void> } {
  const records: ToolCallRecord[] = [];

  return {
    records,
    log: async (record: ToolCallRecord) => {
      records.push(record);
    },
  };
}

function makeSpec(name: string, extra?: Partial<ToolSpec>): ToolSpec {
  return {
    name,
    description: `${name} 的说明`,
    inputSchema: PING_SCHEMA,
    execute: async (): Promise<ToolOutcome> => ({ kind: "ok", data: null }),
    ...extra,
  };
}

/** 一个记录调用次数的工具 */
function countingTool(name: string, schema: Record<string, unknown>, counter: { n: number }): ToolSpec {
  return {
    name,
    description: `${name} 的说明`,
    inputSchema: schema,
    execute: async (): Promise<ToolOutcome> => {
      counter.n += 1;
      return { kind: "ok", data: { ok: true } };
    },
  };
}

const CONTEXT = {
  sessionId: "11111111-1111-4111-8111-111111111111",
  restaurantId: "22222222-2222-4222-8222-222222222222",
  tableId: null,
};

function call(name: string, args: string) {
  return { id: "call_1", name, arguments: args };
}

describe("createToolRegistry：登记与白名单", () => {
  it("definitions() 正好是登记的那几个，inputSchema 就是登记时那份", () => {
    const ping = makeSpec("ping");
    const echo = makeSpec("echo", { inputSchema: ECHO_SCHEMA });

    const registry = createToolRegistry([ping, echo]);

    const definitions = registry.definitions();

    expect(definitions.map((d) => d.name)).toEqual(["ping", "echo"]);
    expect(definitions[0]?.description).toBe("ping 的说明");
    expect(definitions[1]?.inputSchema).toBe(ECHO_SCHEMA);
  });

  it("白名单外的名字（含原型链上的）一律拒，工具不会被调用", async () => {
    const counter = { n: 0 };
    const registry = createToolRegistry([countingTool("echo", ECHO_SCHEMA, counter)]);
    const { records, log } = makeLogger();

    const names = ["create_order", "delete_menu", "sql_query", "__proto__", "constructor", ""];

    for (const name of names) {
      const result = await registry.run(call(name, "{}"), CONTEXT, log);

      expect(result.status).toBe("rejected_not_allowed");
      expect(result.errorCode).toBe("tool_not_allowed");
      expect(result.content).toBe('{"error":"tool_not_allowed"}');
    }

    expect(counter.n).toBe(0);
    expect(records).toHaveLength(names.length);
    expect(records.map((r) => r.toolName)).toEqual(names);
    expect(records.every((r) => r.status === "rejected_not_allowed")).toBe(true);
    expect(records.every((r) => r.durationMs === null)).toBe(true);
  });

  it("参数不合格一律拒：不是 JSON、不是对象、类型不对、缺字段、多字段、超长", async () => {
    const counter = { n: 0 };
    const registry = createToolRegistry([countingTool("echo", ECHO_SCHEMA, counter)]);
    const { records, log } = makeLogger();

    const badArgumentStrings = [
      "not json",
      "[]",
      "null",
      "123",
      "{}",
      '{"item_id":123}',
      `{"item_id":"${"x".repeat(65)}"}`,
      '{"item_id":"a","restaurant_id":"b"}',
      '{"__proto__":{"x":1},"item_id":"a"}',
    ];

    for (const args of badArgumentStrings) {
      const result = await registry.run(call("echo", args), CONTEXT, log);

      expect(result.status).toBe("rejected_bad_args");
      expect(result.errorCode).toBe("invalid_arguments");
      expect(result.content).toBe('{"error":"invalid_arguments"}');
    }

    expect(counter.n).toBe(0);
    expect(records).toHaveLength(badArgumentStrings.length);

    // 解析不了的按原始字符串存；能解析的存解析结果
    const asStrings = records.filter((r) => typeof r.arguments === "string");
    expect(asStrings).toHaveLength(1);
    expect(asStrings[0]?.arguments).toBe("not json");

    const asNull = records.filter((r) => r.arguments === null);
    expect(asNull).toHaveLength(1);

    const asNumber = records.filter((r) => r.arguments === 123);
    expect(asNumber).toHaveLength(1);
  });

  it("无参数工具：空串和 {} 都算合格；多传字段就拒", async () => {
    const counter = { n: 0 };
    const registry = createToolRegistry([countingTool("ping", PING_SCHEMA, counter)]);
    const { log } = makeLogger();

    const empty = await registry.run(call("ping", ""), CONTEXT, log);
    expect(empty.status).toBe("ok");
    expect(empty.errorCode).toBeNull();

    const braces = await registry.run(call("ping", "{}"), CONTEXT, log);
    expect(braces.status).toBe("ok");

    const extra = await registry.run(call("ping", '{"restaurant_id":"x"}'), CONTEXT, log);
    expect(extra.status).toBe("rejected_bad_args");
    expect(extra.errorCode).toBe("invalid_arguments");

    expect(counter.n).toBe(2);
  });

  it("执行函数抛错 → error / tool_failed，报错原文不进 content、不进日志", async () => {
    const registry = createToolRegistry([
      makeSpec("boom", {
        execute: async () => {
          throw new Error("secret-db-detail");
        },
      }),
    ]);

    const { records, log } = makeLogger();

    const result = await registry.run(call("boom", "{}"), CONTEXT, log);

    expect(result.status).toBe("error");
    expect(result.errorCode).toBe("tool_failed");
    expect(result.content).toBe('{"error":"tool_failed"}');
    expect(result.content).not.toContain("secret-db-detail");

    expect(records).toHaveLength(1);
    expect(JSON.stringify(records[0])).not.toContain("secret-db-detail");
  });

  it("执行函数返回 not_found → content 是 {\"error\":\"...\"}", async () => {
    const registry = createToolRegistry([
      makeSpec("find", {
        execute: async (): Promise<ToolOutcome> => ({ kind: "not_found", errorCode: "item_not_found" }),
      }),
    ]);

    const { records, log } = makeLogger();
    const result = await registry.run(call("find", "{}"), CONTEXT, log);

    expect(result.status).toBe("not_found");
    expect(result.errorCode).toBe("item_not_found");
    expect(result.content).toBe('{"error":"item_not_found"}');
    expect(records[0]?.errorCode).toBe("item_not_found");
  });

  it("reject：记成 rejected_limit，工具不会被调用", async () => {
    const counter = { n: 0 };
    const registry = createToolRegistry([countingTool("ping", PING_SCHEMA, counter)]);
    const { records, log } = makeLogger();

    const result = await registry.reject(call("ping", "{}"), CONTEXT, log, "tool_round_limit");

    expect(result.status).toBe("rejected_limit");
    expect(result.errorCode).toBe("tool_round_limit");
    expect(result.content).toBe('{"error":"tool_round_limit"}');
    expect(counter.n).toBe(0);

    expect(records).toHaveLength(1);
    expect(records[0]?.status).toBe("rejected_limit");
    expect(records[0]?.durationMs).toBeNull();
  });

  it("超长的工具名在日志里只留前 200 字", async () => {
    const registry = createToolRegistry([makeSpec("ping")]);
    const { records, log } = makeLogger();

    await registry.run(call("a".repeat(300), "{}"), CONTEXT, log);

    expect(records[0]?.toolName).toHaveLength(200);
  });
});

describe("createToolRegistry：登记时就要拦下的写法错误", () => {
  it("名字重复 → 抛错", () => {
    expect(() => createToolRegistry([makeSpec("ping"), makeSpec("ping")])).toThrow();
  });

  it("名字带空格 / 太长 / 空 → 抛错", () => {
    expect(() => createToolRegistry([makeSpec("bad name")])).toThrow();
    expect(() => createToolRegistry([makeSpec("")])).toThrow();
    expect(() => createToolRegistry([makeSpec("a".repeat(65))])).toThrow();
  });

  it("schema 不是 type: object，或没写 additionalProperties: false → 抛错", () => {
    expect(() =>
      createToolRegistry([makeSpec("noType", { inputSchema: { properties: {} } })]),
    ).toThrow();

    expect(() =>
      createToolRegistry([
        makeSpec("noAdditional", { inputSchema: { type: "object", properties: {} } }),
      ]),
    ).toThrow();
  });
});

describe("带原因的打回（C10）", () => {
  it("not_found 带 details：content 和 output 都对得上", async () => {
    const registry = createToolRegistry([
      makeSpec("find", {
        execute: async (): Promise<ToolOutcome> => ({
          kind: "not_found",
          errorCode: "item_not_found",
          details: { item_ids: ["x"] },
        }),
      }),
    ]);

    const { records, log } = makeLogger();
    const result = await registry.run(call("find", "{}"), CONTEXT, log);

    expect(result.status).toBe("not_found");
    expect(result.errorCode).toBe("item_not_found");
    expect(result.content).toBe('{"error":"item_not_found","item_ids":["x"]}');
    expect(records[0]?.output).toEqual(JSON.parse(result.content));
  });

  it("rejected_rule：status / errorCode / content / output 都对，durationMs 是数字", async () => {
    const registry = createToolRegistry([
      makeSpec("check", {
        execute: async (): Promise<ToolOutcome> => ({
          kind: "rejected_rule",
          errorCode: "over_budget",
          details: { total_cents: 30001, budget_cents: 30000 },
        }),
      }),
    ]);

    const { records, log } = makeLogger();
    const result = await registry.run(call("check", "{}"), CONTEXT, log);

    expect(result.status).toBe("rejected_rule");
    expect(result.errorCode).toBe("over_budget");
    expect(result.content).toBe('{"error":"over_budget","total_cents":30001,"budget_cents":30000}');
    expect(records[0]?.output).toEqual(JSON.parse(result.content));
    expect(typeof records[0]?.durationMs).toBe("number");
  });

  it("bad_args：status 是 rejected_bad_args，errorCode 固定 invalid_arguments", async () => {
    const registry = createToolRegistry([
      makeSpec("check", {
        execute: async (): Promise<ToolOutcome> => ({
          kind: "bad_args",
          details: { duplicate_item_ids: ["a"] },
        }),
      }),
    ]);

    const { records, log } = makeLogger();
    const result = await registry.run(call("check", "{}"), CONTEXT, log);

    expect(result.status).toBe("rejected_bad_args");
    expect(result.errorCode).toBe("invalid_arguments");
    expect(result.content).toBe('{"error":"invalid_arguments","duplicate_item_ids":["a"]}');
    expect(records[0]?.output).toEqual(JSON.parse(result.content));
  });

  it("output 不变式：每条路径的 output 都深度等于 JSON.parse(content)", async () => {
    const registry = createToolRegistry([
      makeSpec("obj", {
        execute: async (): Promise<ToolOutcome> => ({ kind: "ok", data: { a: 1 } }),
      }),
      makeSpec("nothing", {
        execute: async (): Promise<ToolOutcome> => ({ kind: "ok", data: undefined }),
      }),
      makeSpec("boom", {
        execute: async (): Promise<ToolOutcome> => {
          throw new Error("secret-db-detail");
        },
      }),
    ]);

    const { records, log } = makeLogger();

    const results = [
      await registry.run(call("obj", "{}"), CONTEXT, log), // ok（data 是对象）
      await registry.run(call("nothing", "{}"), CONTEXT, log), // ok（data 是 undefined）
      await registry.run(call("create_order", "{}"), CONTEXT, log), // 白名单外
      await registry.run(call("obj", "not json"), CONTEXT, log), // 不是 JSON
      await registry.run(call("obj", '{"x":1}'), CONTEXT, log), // Ajv 不过
      await registry.run(call("boom", "{}"), CONTEXT, log), // 抛错
      await registry.reject(call("obj", "{}"), CONTEXT, log, "tool_round_limit"), // reject()
    ];

    expect(records).toHaveLength(results.length);

    for (let index = 0; index < results.length; index += 1) {
      const result = results[index];
      const record = records[index];

      if (!result || !record) {
        throw new Error("日志条数和结果条数对不上");
      }

      expect(record.output).toEqual(JSON.parse(result.content));
    }

    // data 是 undefined → content 是 "null"、output 是 null
    expect(results[1]?.content).toBe("null");
    expect(records[1]?.output).toBeNull();

    // 抛错那条记成 tool_failed，且不含报错原文
    expect(records[5]?.output).toEqual({ error: "tool_failed" });
    expect(JSON.stringify(records[5])).not.toContain("secret-db-detail");

    // reject() 那条
    expect(records[6]?.output).toEqual({ error: "tool_round_limit" });
  });
});
