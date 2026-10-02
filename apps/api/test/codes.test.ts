import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";

// 测试由根目录的 `pnpm -r --if-present test` 启动，cwd 就是本包目录，仓库根在它上两级。
const repoRoot = path.resolve(process.cwd(), "../..");

config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL：请在仓库根目录创建 .env，或设置同名环境变量");
}

const db = createDb(databaseUrl);

// 故意不传 adminToken：这个接口是公开的，不该受管理员校验影响
const app = buildApp({ logger: false, db });

afterAll(async () => {
  await app.close();
  await db.$client.end();
});

/** path 段必须是已经编码好的（调用方负责 encodeURIComponent） */
function getCode(encodedSegment: string, headers?: Record<string, string>) {
  return app.inject({ method: "GET", url: `/api/codes/${encodedSegment}`, headers });
}

describe("GET /api/codes/:codeId", () => {
  it("AC-T00001 → 200，桌号 1", async () => {
    const response = await getCode("AC-T00001");

    expect(response.statusCode).toBe(200);

    const body = response.json();
    expect(body.code).toBe("AC-T00001");
    expect(body.table.label).toBe("1");
    expect(body.restaurant.name).toBe("川味小馆");
  });

  it("AC-DISABLED → 410 code_disabled", async () => {
    const response = await getCode("AC-DISABLED");

    expect(response.statusCode).toBe(410);
    expect(response.json()).toEqual({ error: "code_disabled" });
  });

  it("AC-ZZZZZZ → 404 code_not_found", async () => {
    const response = await getCode("AC-ZZZZZZ");

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "code_not_found" });
  });

  it("带上乱写的 Authorization 头也照样 200（不走管理员校验）", async () => {
    const response = await getCode("AC-T00001", { authorization: "Bearer totally-wrong-token" });

    expect(response.statusCode).toBe(200);
  });

  it("响应体里不出现 status / organizationId / organization / createdAt / updatedAt", async () => {
    const response = await getCode("AC-T00001");
    expect(response.statusCode).toBe(200);

    const raw = JSON.stringify(response.json());

    for (const forbidden of ["status", "organizationId", "organization", "createdAt", "updatedAt"]) {
      expect(raw).not.toContain(forbidden);
    }
  });
});

describe("GET /api/codes/:codeId 攻击式输入一律 404", () => {
  const attackPaths: Array<{ label: string; path: string }> = [
    { label: "全小写", path: encodeURIComponent("ac-t00001") },
    { label: "含引号与注释符", path: encodeURIComponent("AC-T00001'--") },
    { label: "SQL 注入", path: encodeURIComponent("' OR 1=1") },
    { label: "500 字符长串", path: encodeURIComponent("A".repeat(500)) },
    { label: "中文", path: "%E4%B8%AD" },
  ];

  for (const attack of attackPaths) {
    it(`${attack.label} → 404 code_not_found（不是 500）`, async () => {
      const response = await getCode(attack.path);

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: "code_not_found" });
    });
  }
});
