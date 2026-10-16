import path from "node:path";

import {
  ModelConfigError,
  createChatModelFromEnv,
  type ChatModel,
} from "@agent-code/agent-core";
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

/**
 * 限速要按真实客户端 IP 分桶。web / admin / personal 的 Next 服务和 API 在同一台机器上，
 * 请求经 Next 转发进来，对端是回环地址，真实 IP 在 X-Forwarded-For 里。
 * 默认只信任回环对端（"loopback"）；直连 API 的外部请求带的 X-Forwarded-For 一律无效。
 * API_TRUST_PROXY=off 关闭；也可填 proxy-addr 认的地址 / 网段（逗号分隔）。
 */
function resolveTrustProxy(raw: string | undefined): boolean | string[] {
  const value = (raw ?? "loopback").trim();
  if (value === "" || value === "off" || value === "false") {
    return false;
  }
  return value.split(",").map((part) => part.trim()).filter(Boolean);
}

/**
 * 配置错了就在启动时退出并说清原因 —— 不然要等顾客发第一条消息才崩。
 *
 * 写成函数是为了让 TS 看清「要么返回、要么退出」，避免 `let` + 先声明后赋值
 * 触发「使用前可能未赋值」。
 */
function loadChatModel(): ChatModel {
  try {
    return createChatModelFromEnv(process.env);
  } catch (error) {
    if (error instanceof ModelConfigError) {
      // 错误信息里只有变量名，没有值；key 不会被打出来
      console.error(`模型配置错误：${error.message}`);
      process.exit(1);
    }

    throw error;
  }
}

const chatModel = loadChatModel();

const db = createDb(databaseUrl);
const app = buildApp({
  db,
  adminToken: process.env.ADMIN_TOKEN ?? "",
  webBaseUrl: process.env.WEB_BASE_URL,
  apiBaseUrl: process.env.API_BASE_URL,
  chatModel,
  trustProxy: resolveTrustProxy(process.env.API_TRUST_PROXY),
});

const start = async () => {
  try {
    await app.listen({ port, host: "0.0.0.0" });

    // 只打 provider 和模型名 —— 不打 key、不打 baseUrl
    app.log.info({ provider: chatModel.provider, model: chatModel.modelName }, "模型已就绪");
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
};

start();
