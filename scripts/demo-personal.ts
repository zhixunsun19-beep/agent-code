/**
 * Phase 8 演示：用独立「演示」凭证与钱包，不污染主人个人钱包。
 *
 * 用法（API 已启动）：
 *   pnpm demo:personal
 *   pnpm demo:personal -- "今晚和女朋友吃饭看电影"
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { createDb, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";

import { ASSISTANT_ALLOWED_SKILLS } from "../apps/api/src/assistant/whitelist";
import {
  generateExternalToken,
  hashToken,
  TOKEN_PREFIX_LENGTH,
} from "../apps/api/src/external-auth";
import { resetWalletToSeed } from "../apps/api/src/personal/wallet";

const DEMO_NAME = "至洵的 Agent（演示）";
const DEMO_TOKEN_REL = ".local/personal-demo-token";

const repoRoot = path.resolve(process.cwd());
config({ path: path.join(repoRoot, ".env") });

const apiBase = (process.env.AGENTCODE_API_BASE ?? "http://localhost:4000").replace(/\/$/, "");

function log(line: string): void {
  console.log(line);
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`非 JSON（${response.status}）：${text.slice(0, 200)}`);
  }
}

async function ensureDemoToken(): Promise<string> {
  const tokenFile = path.join(repoRoot, DEMO_TOKEN_REL);
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("缺少 DATABASE_URL");
  }
  const db = createDb(databaseUrl);
  try {
    if (existsSync(tokenFile)) {
      const existing = readFileSync(tokenFile, "utf8").trim();
      if (existing) {
        const [row] = await db
          .select()
          .from(externalClients)
          .where(eq(externalClients.tokenHash, hashToken(existing)))
          .limit(1);
        if (row) {
          await resetWalletToSeed(db, row.id);
          return existing;
        }
      }
    }
    const [named] = await db
      .select()
      .from(externalClients)
      .where(eq(externalClients.name, DEMO_NAME))
      .limit(1);
    if (named) {
      // 演示凭证明文丢失时重建一条新的，并停用旧行以外的方式：直接换 hash
      const token = generateExternalToken();
      await db
        .update(externalClients)
        .set({
          tokenHash: hashToken(token),
          tokenPrefix: token.slice(0, TOKEN_PREFIX_LENGTH),
          allowedSkills: [...ASSISTANT_ALLOWED_SKILLS],
          status: "active",
        })
        .where(eq(externalClients.id, named.id));
      mkdirSync(path.dirname(tokenFile), { recursive: true });
      writeFileSync(tokenFile, `${token}\n`, { encoding: "utf8", mode: 0o600 });
      await resetWalletToSeed(db, named.id);
      return token;
    }
    const token = generateExternalToken();
    const [created] = await db
      .insert(externalClients)
      .values({
        name: DEMO_NAME,
        tokenHash: hashToken(token),
        tokenPrefix: token.slice(0, TOKEN_PREFIX_LENGTH),
        allowedSkills: [...ASSISTANT_ALLOWED_SKILLS],
        status: "active",
      })
      .returning();
    if (!created) throw new Error("创建演示凭证失败");
    mkdirSync(path.dirname(tokenFile), { recursive: true });
    writeFileSync(tokenFile, `${token}\n`, { encoding: "utf8", mode: 0o600 });
    await resetWalletToSeed(db, created.id);
    return token;
  } finally {
    await db.$client.end();
  }
}

async function main(): Promise<void> {
  const token = await ensureDemoToken();
  log(`0) 使用独立演示凭证（${DEMO_NAME}），钱包已重置为 10000。主人钱包不受影响。`);

  // 演示走注入：把 PERSONAL 覆盖成演示 token，调 personal API 需要服务端读这个 token。
  // 个人路由默认读 .local/personal-token；演示改为直接带 Bearer 调公开能力，
  // 并对 /api/personal/* 用环境变量不可行时：临时写 demo token 到请求——
  // 个人路由不认 Authorization，只认本地文件。因此演示前临时切换文件备份。
  const ownerFile = path.join(repoRoot, ".local/personal-token");
  const demoFile = path.join(repoRoot, DEMO_TOKEN_REL);
  const ownerBackup = existsSync(ownerFile) ? readFileSync(ownerFile, "utf8") : null;
  writeFileSync(ownerFile, `${token}\n`, { encoding: "utf8", mode: 0o600 });
  writeFileSync(demoFile, `${token}\n`, { encoding: "utf8", mode: 0o600 });

  const restoreOwner = () => {
    if (ownerBackup != null) {
      writeFileSync(ownerFile, ownerBackup, { encoding: "utf8", mode: 0o600 });
    }
  };

  try {
    const message =
      process.argv.slice(2).filter((arg) => arg !== "--").join(" ").trim() ||
      "今晚和女朋友吃饭看电影，预算 400";

    log("1) 写入演示资料：至洵，女朋友不吃辣，默认预算 400。手机留空。");
    const profileRes = await fetch(`${apiBase}/api/personal/profile`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        display_name: "至洵",
        phone: null,
        dietary: null,
        taste: null,
        default_budget_yuan: 400,
        onboarded: true,
        companions: [{ label: "女朋友", dietary: "不吃辣" }],
      }),
    });
    if (!profileRes.ok) {
      console.error("写资料失败", profileRes.status, await profileRes.text());
      process.exit(1);
    }

    log(`2) 新开对话：${message}`);
    const chatRes = await fetch(`${apiBase}/api/personal/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message,
        contact_name: "至洵",
        contact_phone: "",
      }),
    });
    const chat = await readJson(chatRes);
    if (!chatRes.ok) {
      console.error("排方案失败", chat);
      process.exit(1);
    }
    log(String(chat.reply ?? ""));
    const options = (chat.options as Array<Record<string, unknown>> | undefined) ?? [];
    if (options.length === 0) {
      console.error("没有方案");
      process.exit(1);
    }
    log(`   共 ${options.length} 套。选第一套。`);

    const planRes = await fetch(`${apiBase}/api/personal/plans`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        option: options[0],
        options,
        requirements: chat.requirements,
        selected_index: 0,
        contact_name: "至洵",
        contact_phone: "",
        trace_id: chat.trace_id,
      }),
    });
    const plan = await readJson(planRes);
    if (!planRes.ok) {
      console.error("方案页失败", plan);
      process.exit(1);
    }
    log(`3) 方案页：${plan.plan_url}`);

    const bookRes = await fetch(`${apiBase}/api/personal/plans/${plan.id}/book`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contact_name: "至洵", contact_phone: "" }),
    });
    const book = await readJson(bookRes);
    if (!bookRes.ok) {
      console.error("发起失败", book);
      process.exit(1);
    }
    log(`4) 订位确认：${book.reservation_confirm_url ?? "（这套没有订位）"}`);
    log(`   影票确认：${book.ticket_confirm_url ?? "（这套没有电影）"}`);

    async function confirm(url: unknown): Promise<void> {
      if (typeof url !== "string" || !url) return;
      const tokenPart = url.split("/").pop();
      const kind = url.includes("/t/") ? "tickets" : "reservations";
      const res = await fetch(`${apiBase}/api/${kind}/confirm/${tokenPart}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "confirm" }),
      });
      log(`   确认 ${kind} → ${res.status}`);
    }
    await confirm(book.reservation_confirm_url);
    await confirm(book.ticket_confirm_url);

    const viewed = await readJson(await fetch(`${apiBase}/api/personal/plans/${plan.id}`));
    log(`5) 方案状态：订位=${viewed.reservation_status ?? "—"} 影票=${viewed.ticket_status ?? "—"}`);

    const orderId = viewed.ticket_order_id;
    if (typeof orderId === "string") {
      const opened = await readJson(
        await fetch(`${apiBase}/api/personal/ticket-payments`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ticket_order_id: orderId }),
        }),
      );
      log(`6) 付款确认页：${opened.pay_url} 金额（分）=${opened.amount_cents} 虚拟币`);
      const paid = await readJson(
        await fetch(`${apiBase}/api/personal/payments/${opened.id}/confirm`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ amount_cents: 1 }),
        }),
      );
      log(`   已付。余额（分）=${paid.balance_cents}。请求体里的 1 分被忽略。`);

      const refund = await readJson(
        await fetch(`${apiBase}/api/personal/plans/${plan.id}/refund`, {
          method: "POST",
        }),
      );
      log(`7) 方案页退票：${refund.ticket_refund_url ?? JSON.stringify(refund)}`);
      await confirm(refund.ticket_refund_url);
      await fetch(`${apiBase}/api/personal/plans/${plan.id}`);
    } else {
      log("6) 这套没有电影票，跳过付款。");
    }

    const wallet = await readJson(await fetch(`${apiBase}/api/personal/wallet`));
    log(`8) 演示钱包余额（分）=${wallet.balance_cents} 币种=${wallet.currency}`);
    const entries = (wallet.entries as Array<Record<string, unknown>> | undefined) ?? [];
    for (const entry of entries) {
      log(
        `   ${entry.kind} ${entry.amount_cents} ${entry.merchant_name ?? ""} ${entry.item_label} ${entry.status}`,
      );
    }
    log("演示结束。主人个人钱包未被写入。虚拟币不是真钱。");
  } finally {
    restoreOwner();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
