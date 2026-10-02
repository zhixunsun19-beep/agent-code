import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";

import { buildApp } from "./app";

// `pnpm --filter @agent-code/api dev` 的 cwd 是 apps/api，仓库根在它上两级
config({ path: path.resolve(process.cwd(), "../..", ".env") });

const port = Number(process.env.API_PORT ?? 4000);
const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL：请先在仓库根目录执行 `cp .env.example .env`");
}

const db = createDb(databaseUrl);
const app = buildApp({
  db,
  adminToken: process.env.ADMIN_TOKEN ?? "",
  webBaseUrl: process.env.WEB_BASE_URL,
});

const start = async () => {
  try {
    await app.listen({ port, host: "0.0.0.0" });
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
};

start();
