import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import jsQR from "jsqr";
import JSZip from "jszip";
import { PNG } from "pngjs";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";

// 测试由根目录的 `pnpm -r --if-present test` 启动，cwd 就是本包目录，仓库根在它上两级。
const repoRoot = path.resolve(process.cwd(), "../..");

config({ path: path.join(repoRoot, ".env") });

const ADMIN_TOKEN = "test-admin-token";
const DEFAULT_WEB_BASE_URL = "http://localhost:3000";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL：请在仓库根目录创建 .env，或设置同名环境变量");
}

const db = createDb(databaseUrl);
const app = buildApp({ logger: false, db, adminToken: ADMIN_TOKEN });

// 故意传一个末尾带斜杠的地址，顺便验证 buildCodeUrl 会去掉多余的斜杠
const customBaseUrlApp = buildApp({
  logger: false,
  db,
  adminToken: ADMIN_TOKEN,
  webBaseUrl: "https://demo.example.com/",
});

afterAll(async () => {
  await app.close();
  await customBaseUrlApp.close();
  await db.$client.end();
});

const auth = { authorization: `Bearer ${ADMIN_TOKEN}` };

/** 把 PNG 解回二维码里的文字。两个包的测试各写一份，不为它新建共享包。 */
function decodePng(png: Buffer): string | null {
  const image = PNG.sync.read(png);
  const decoded = jsQR(new Uint8ClampedArray(image.data), image.width, image.height);

  return decoded?.data ?? null;
}

/** 种子里那 10 个可用的码，按桌号 1~10 */
const expectedFileNames = Array.from({ length: 10 }, (_, index) => {
  const label = String(index + 1).padStart(2, "0");
  const code = String(index + 1).padStart(5, "0");

  return `桌${label}_AC-T${code}.png`;
});

const QR_ENDPOINTS = ["/api/admin/codes/AC-T00001/qr.png", "/api/admin/qr/batch.zip"];

describe("单张二维码下载", () => {
  it("AC-T00001 → 200，image/png，能解回链接", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/admin/codes/AC-T00001/qr.png",
      headers: auth,
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("image/png");
    expect(decodePng(response.rawPayload)).toBe(`${DEFAULT_WEB_BASE_URL}/a/AC-T00001`);
  });

  it("AC-DISABLED → 410 code_disabled", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/admin/codes/AC-DISABLED/qr.png",
      headers: auth,
    });

    expect(response.statusCode).toBe(410);
    expect(response.json()).toEqual({ error: "code_disabled" });
  });

  it("AC-ZZZZZZ → 404 code_not_found", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/admin/codes/AC-ZZZZZZ/qr.png",
      headers: auth,
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "code_not_found" });
  });

  it("webBaseUrl 是传进去的值，地址没写死", async () => {
    const response = await customBaseUrlApp.inject({
      method: "GET",
      url: "/api/admin/codes/AC-T00001/qr.png",
      headers: auth,
    });

    expect(response.statusCode).toBe(200);
    expect(decodePng(response.rawPayload)).toBe("https://demo.example.com/a/AC-T00001");
  });
});

describe("批量 zip 下载", () => {
  it("正好 10 张、没有停用码、内容对得上", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/admin/qr/batch.zip",
      headers: auth,
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("application/zip");
    expect(response.headers["content-disposition"]).toContain('filename="agent-code-qr.zip"');

    const zip = await JSZip.loadAsync(response.rawPayload);
    const names = Object.keys(zip.files).sort();

    expect(names).toEqual([...expectedFileNames].sort());

    for (const name of names) {
      expect(name).not.toContain("AC-DISABLED");
    }

    // 抽一张验证内容
    const sample = zip.file("桌07_AC-T00007.png");
    expect(sample).not.toBeNull();

    const png = await sample?.async("nodebuffer");
    expect(png).toBeDefined();

    if (png) {
      expect(decodePng(png)).toBe(`${DEFAULT_WEB_BASE_URL}/a/AC-T00007`);
    }
  });
});

describe("二维码接口的鉴权", () => {
  it("不带 token → 401", async () => {
    for (const url of QR_ENDPOINTS) {
      const response = await app.inject({ method: "GET", url });

      expect(response.statusCode).toBe(401);
    }
  });

  it("带错 token → 401", async () => {
    for (const url of QR_ENDPOINTS) {
      const response = await app.inject({
        method: "GET",
        url,
        headers: { authorization: "Bearer definitely-wrong-token" },
      });

      expect(response.statusCode).toBe(401);
    }
  });
});
