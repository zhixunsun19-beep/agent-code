/**
 * C28b：商场 Card 对齐 A2A 形状。
 * 新位置 /.well-known/agent-card.json；旧路径（agent.json 平台列表、/api/agents/:id/card）照旧可用；
 * skills 与真实工具逐项对比一致，故意改坏会被对比函数抓出来。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import {
  A2A_PROTOCOL_VERSION,
  MESSAGE_SEND_DEFAULT_RATE_LIMIT,
  compareCardSkillsWithTools,
} from "../src/a2a-card";
import { buildApp } from "../src/app";
import { ensureBuiltinExternalSkillsRegistered } from "../src/external-skills-builtin";
import { getExternalSkillHandler, listExternalSkillNamesForType } from "../src/external-skills";
import { createMallReadonlyToolRegistry } from "../src/mall-skills";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const MALL_ID = "a2000000-0000-4000-8000-000000000001";
const RESTAURANT_AGENT_ID = "c0000000-0000-4000-8000-000000000099";
const API_BASE = "http://localhost:4000";

const db = createDb(databaseUrl);
const app = buildApp({
  logger: false,
  db,
  chatModel: createFakeChatModel(),
  adminToken: "test-admin-token-c28b",
  apiBaseUrl: API_BASE,
});

ensureBuiltinExternalSkillsRegistered();

afterAll(async () => {
  await db.$client.end();
  await app.close();
});

type A2aCard = {
  name: string;
  description: string;
  version: string;
  supportedInterfaces: Array<{ url: string; protocolBinding: string; protocolVersion: string }>;
  capabilities: {
    streaming: boolean;
    pushNotifications: boolean;
    extendedAgentCard: boolean;
    extensions: Array<{ uri: string; params?: Record<string, unknown> }>;
  };
  securitySchemes: Record<string, { httpAuthSecurityScheme: { scheme: string } }>;
  defaultInputModes: string[];
  defaultOutputModes: string[];
  skills: Array<{
    id: string;
    name: string;
    description: string;
    tags: string[];
    readonly: boolean;
    input_schema: Record<string, unknown>;
  }>;
  message_send_url: string;
  // 旧字段
  business_type: string;
  authentication: { schemes: string[] };
  url: string;
  protocol: string;
  merchants: unknown[];
};

describe("C29b：3002 发现商场 Card", () => {
  it("GET /api/personal/mall-card 与 /.well-known/agent-card.json 一致，提问入口对得上 message:send", async () => {
    const wellKnown = await app.inject({ method: "GET", url: "/.well-known/agent-card.json" });
    const proxied = await app.inject({ method: "GET", url: "/api/personal/mall-card" });
    expect(proxied.statusCode).toBe(200);
    expect(proxied.json()).toEqual(wellKnown.json());
    const card = proxied.json() as {
      name: string;
      skills: Array<{ id: string; readonly?: boolean }>;
      message_send_url: string;
    };
    expect(card.name.length).toBeGreaterThan(0);
    expect(card.skills.some((s) => s.id === "ask" && s.readonly !== false)).toBe(true);
    expect(card.message_send_url).toBe(`${API_BASE}/api/agents/${MALL_AGENT_ID}/message:send`);
  });
});

describe("C28b：/.well-known/agent-card.json", () => {
  it("返回商场名片，A2A 必填字段齐全", async () => {
    const response = await app.inject({ method: "GET", url: "/.well-known/agent-card.json" });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("application/json");
    const card = response.json() as A2aCard;

    // A2A AgentCard 必填：name / description / supportedInterfaces / version / capabilities /
    // defaultInputModes / defaultOutputModes / skills
    expect(card.name).toContain("龙湖·北城天街");
    expect(card.description.length).toBeGreaterThan(0);
    expect(card.version).toBeTruthy();
    expect(card.supportedInterfaces).toEqual([
      {
        url: `${API_BASE}/api/agents/${MALL_AGENT_ID}`,
        protocolBinding: "HTTP+JSON",
        protocolVersion: A2A_PROTOCOL_VERSION,
      },
    ]);
    expect(card.capabilities.streaming).toBe(false);
    expect(card.capabilities.pushNotifications).toBe(false);
    expect(card.capabilities.extendedAgentCard).toBe(false);
    expect(card.defaultInputModes).toEqual(["text/plain"]);
    expect(card.defaultOutputModes).toContain("text/plain");
    expect(card.securitySchemes.bearer?.httpAuthSecurityScheme.scheme).toBe("Bearer");
    expect(card.message_send_url).toBe(`${API_BASE}/api/agents/${MALL_AGENT_ID}/message:send`);

    const ext = card.capabilities.extensions.find((e) => e.uri.includes("mall-message-send"));
    expect(ext?.params).toMatchObject({
      endpoint: card.message_send_url,
      text_only: true,
      readonly: true,
      max_chars: 200,
      default_rate_limit_per_minute: MESSAGE_SEND_DEFAULT_RATE_LIMIT,
    });

    // 每个 skill 都有 A2A 必填的 id / name / description / tags
    for (const skill of card.skills) {
      expect(skill.id).toBe(skill.name);
      expect(skill.description.length).toBeGreaterThan(0);
      expect(skill.tags.length).toBeGreaterThan(0);
    }
  });

  it("内容与旧的 /api/agents/<商场>/card 完全一致；旧字段还在", async () => {
    const fresh = await app.inject({ method: "GET", url: "/.well-known/agent-card.json" });
    const old = await app.inject({ method: "GET", url: `/api/agents/${MALL_AGENT_ID}/card` });
    expect(old.statusCode).toBe(200);
    expect(fresh.json()).toEqual(old.json());
    const card = old.json() as A2aCard;
    expect(card.business_type).toBe("mall");
    expect(card.authentication.schemes).toEqual(["Bearer"]);
    expect(card.url).toContain(`/api/agents/${MALL_AGENT_ID}/skills/`);
    expect(card.protocol).toBe("agent-code-external-skills/v1");
    expect(Array.isArray(card.merchants)).toBe(true);
  });

  it("回归：旧 /.well-known/agent.json 平台列表仍可用，另加 agent_card 指针", async () => {
    const response = await app.inject({ method: "GET", url: "/.well-known/agent.json" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      agents: Array<{ business_type: string; card: string }>;
      agent_card?: string;
    };
    expect(body.agents.some((a) => a.business_type === "mall")).toBe(true);
    expect(body.agents.filter((a) => a.business_type === "mall")).toHaveLength(1);
    expect(body.agents.find((a) => a.business_type === "mall")?.card).toContain(MALL_AGENT_ID);
    expect(body.agents.every((a) => a.card.endsWith("/card"))).toBe(true);
    expect(body.agent_card).toBe(`${API_BASE}/.well-known/agent-card.json`);
  });

  it("餐厅 Card 不冒充 A2A 问答入口（没有 supportedInterfaces）", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/agents/${RESTAURANT_AGENT_ID}/card`,
    });
    const card = response.json() as Record<string, unknown>;
    expect(card.supportedInterfaces).toBeUndefined();
    expect(card.message_send_url).toBeUndefined();
  });
});

describe("C28b：skills 与真实工具一致", () => {
  it("Card skills = C27e 清单 = 注册表 = 已注册 handler = 真实只读工具（含入参 schema）", async () => {
    const card = (
      await app.inject({ method: "GET", url: "/.well-known/agent-card.json" })
    ).json() as A2aCard;
    const list = (
      await app.inject({ method: "GET", url: `/api/agents/${MALL_AGENT_ID}/skills` })
    ).json() as { skills: Array<{ name: string; readonly: boolean }> };

    expect(card.skills.map((s) => s.name)).toEqual(listExternalSkillNamesForType("mall"));
    expect(card.skills.map((s) => s.name)).toEqual(list.skills.map((s) => s.name));
    expect(card.skills.map((s) => s.readonly)).toEqual(list.skills.map((s) => s.readonly));

    const registry = createMallReadonlyToolRegistry(db, MALL_ID, API_BASE);
    const diffs = compareCardSkillsWithTools({
      businessType: "mall",
      cardSkills: card.skills,
      registryTools: registry.definitions(),
      hasHandler: (name) => Boolean(getExternalSkillHandler(name)),
    });
    expect(diffs).toEqual([]);
    // 模型可调的只读工具 + ask 本身
    expect(registry.definitions().map((t) => t.name).sort()).toEqual(
      card.skills.map((s) => s.name).filter((n) => n !== "ask").sort(),
    );
  });

  it("故意改坏 Card（多一个写能力 / 少一个工具 / 改 schema / 标成非只读）→ 对比函数能抓到", async () => {
    const card = (
      await app.inject({ method: "GET", url: "/.well-known/agent-card.json" })
    ).json() as A2aCard;
    const registry = createMallReadonlyToolRegistry(db, MALL_ID, API_BASE);
    const run = (skills: A2aCard["skills"], hasHandler = true) =>
      compareCardSkillsWithTools({
        businessType: "mall",
        cardSkills: skills,
        registryTools: registry.definitions(),
        hasHandler: () => hasHandler,
      });

    const withWrite = [
      ...card.skills,
      { ...card.skills[0]!, id: "place_order", name: "place_order", readonly: false },
    ];
    expect(run(withWrite).map((d) => d.kind)).toEqual(
      expect.arrayContaining(["card_has_unknown_skill", "not_readonly"]),
    );

    expect(run(card.skills.filter((s) => s.name !== "walking_minutes")).map((d) => d.kind)).toEqual(
      expect.arrayContaining(["card_missing_skill", "tool_not_on_card"]),
    );

    const tampered = card.skills.map((s) =>
      s.name === "search_merchants" ? { ...s, input_schema: { type: "object" } } : s,
    );
    expect(run(tampered).some((d) => d.kind === "schema_mismatch")).toBe(true);

    expect(run(card.skills, false).some((d) => d.kind === "no_handler_for_skill")).toBe(true);
  });
});
