/**
 * Phase 8 演示：资料 → 方案 → 店家确认 → 虚拟币付款 → 退票退回钱包。
 *
 * 用法（API 已启动，且已 pnpm personal:init）：
 *   pnpm demo:personal
 *   pnpm demo:personal -- "今晚和女朋友吃饭看电影"
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { config } from "dotenv";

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

async function main(): Promise<void> {
  const tokenFile = path.join(repoRoot, ".local/personal-token");
  const token = (process.env.PERSONAL_CLIENT_TOKEN ?? "").trim() ||
    (existsSync(tokenFile) ? readFileSync(tokenFile, "utf8").trim() : "");
  if (!token) {
    console.error("缺少个人 Agent 凭证。请先 pnpm personal:init");
    process.exit(1);
  }

  const message =
    process.argv.slice(2).filter((arg) => arg !== "--").join(" ").trim() ||
    "今晚和女朋友吃饭看电影，预算 400";

  log("0) 写入我的资料：至洵，女朋友不吃辣，默认预算 400。手机留空也行，订位时演示用一个号码。");
  const profileRes = await fetch(`${apiBase}/api/personal/profile`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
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
  log("   资料已保存。没填的字段保持空。");

  log(`1) 新开对话：${message}`);
  const chatRes = await fetch(`${apiBase}/api/personal/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      message,
      contact_name: "至洵",
      contact_phone: "13800138000",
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
      contact_phone: "13800138000",
      trace_id: chat.trace_id,
    }),
  });
  const plan = await readJson(planRes);
  if (!planRes.ok) {
    console.error("方案页失败", plan);
    process.exit(1);
  }
  log(`2) 方案页：${plan.plan_url}`);

  const bookRes = await fetch(`${apiBase}/api/personal/plans/${plan.id}/book`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ contact_name: "至洵", contact_phone: "13800138000" }),
  });
  const book = await readJson(bookRes);
  if (!bookRes.ok) {
    console.error("发起失败", book);
    process.exit(1);
  }
  log(`3) 订位确认：${book.reservation_confirm_url ?? "（这套没有订位）"}`);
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
  log(`4) 方案状态：订位=${viewed.reservation_status ?? "—"} 影票=${viewed.ticket_status ?? "—"}`);

  const orderId = viewed.ticket_order_id;
  if (typeof orderId === "string") {
    const opened = await readJson(
      await fetch(`${apiBase}/api/personal/ticket-payments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ticket_order_id: orderId }),
      }),
    );
    log(`5) 付款确认页：${opened.pay_url} 金额（分）=${opened.amount_cents} 虚拟币`);
    const paid = await readJson(
      await fetch(`${apiBase}/api/personal/payments/${opened.id}/confirm`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ amount_cents: 1 }),
      }),
    );
    log(`   已付。余额（分）=${paid.balance_cents}。请求体里的 1 分被忽略。`);

    const selected = viewed.selected_option as { cinema_agent_id?: string } | null;
    const cinemaId = selected?.cinema_agent_id;
    if (cinemaId) {
      const refund = await readJson(
        await fetch(`${apiBase}/api/agents/${cinemaId}/skills/request_refund`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ order_id: orderId }),
        }),
      );
      log(`6) 退票确认：${refund.confirm_url ?? JSON.stringify(refund)}`);
      await confirm(refund.confirm_url);
      await fetch(`${apiBase}/api/personal/plans/${plan.id}`);
    }
  } else {
    log("5) 这套没有电影票，跳过付款。");
  }

  const wallet = await readJson(await fetch(`${apiBase}/api/personal/wallet`));
  log(`7) 钱包余额（分）=${wallet.balance_cents} 币种=${wallet.currency}`);
  const entries = (wallet.entries as Array<Record<string, unknown>> | undefined) ?? [];
  for (const entry of entries) {
    log(
      `   ${entry.kind} ${entry.amount_cents} ${entry.merchant_name ?? ""} ${entry.item_label} ${entry.status}`,
    );
  }
  log("演示结束。虚拟币不是真钱。");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
