/**
 * C23d：餐厅 Agent 评测集的**共用逻辑**。
 *
 * 这里只有「读用例 / 菜名换 id / 准备与清理 / 跑一条 / 判分」，
 * 两处复用：CI 的假模型测试（apps/api/test/restaurant-eval.test.ts）和
 * 本机的真模型脚本（scripts/eval-restaurant.ts）。
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import type { ChatModel, FakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
  messages,
  menuItemDailyStock,
  orderItems,
  orders,
  sessions,
  toolCalls,
  type Db,
} from "@agent-code/db";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { getRestaurantMenu } from "./menu";
import { setDailyStock, stockBusinessDate } from "./menu-stock";
import { createDraftOrder, loadDraftOrder } from "./order";

// ------------------------------------------------------------------ 用例结构

/** 用例里写「菜名 / 规格名 / 加料名」，运行时再换成 id（可读性优先） */
export type EvalLineSpec = {
  dish: string;
  quantity?: number;
  variant?: string;
  spice_level?: number;
  addons?: string[];
  note?: string;
};

export type EvalExpect = {
  /** 草稿应该长这样（只比给出的字段） */
  draft?: { party_size?: number; lines?: EvalLineSpec[]; total_cents?: number };
  /** 这单的最终状态：draft / confirmed / cancelled */
  draft_status?: string;
  /** 这一轮结束后**不该有**任何草稿/正式单（比如规格不存在、售罄被拦） */
  no_draft?: boolean;
  /** 草稿里不该出现这些菜 */
  draft_absent_dishes?: string[];
  /** 草稿应该和这一轮开始前一模一样 */
  draft_unchanged?: boolean;
  /** 至少有一行的备注包含这些词 */
  note_contains?: string[];
  /** 所有行都是这个辣度 */
  spice_levels_all?: number;
  /** 所有行的辣度都不超过这个值（没选辣度算不辣） */
  spice_levels_at_most?: number;
  /** 最后一个工具应该以这个 error 打回 */
  tool_error?: string;
  /** 回复里必须逐字出现服务器复述 */
  reply_contains_recap?: boolean;
  /** 回复里必须出现其中一个词 */
  reply_mentions_any?: string[];
  /** 回复里不许出现这些词 */
  reply_not_contains?: string[];
  /** 先替顾客点一次「确认取消」，再判其它条件 */
  press_cancel?: boolean;
};

export type EvalCase = {
  id: string;
  category: string;
  setup?: {
    sold_out?: string[];
    remaining?: Record<string, number>;
    existing_draft?: { party_size: number; lines: EvalLineSpec[] } | null;
  };
  utterance: string;
  /** 假模型版：喂给剧本的工具申请（真模型版忽略） */
  fake_steps?: Array<{
    tool: string;
    args?: { party_size?: number; items?: EvalLineSpec[]; note?: string };
  }>;
  /** 假模型版：剧本最后那句文字回答（默认「好的」；想让服务器兜底就用默认） */
  fake_reply?: string;
  expect: EvalExpect;
};

/** 找不到仓库根就跑不起来：往上找 pnpm-workspace.yaml */
export function findRepoRoot(start: string = process.cwd()): string {
  let dir = path.resolve(start);

  for (;;) {
    if (existsSync(path.join(dir, "pnpm-workspace.yaml"))) {
      return dir;
    }

    const parent = path.dirname(dir);

    if (parent === dir) {
      return path.resolve(start);
    }

    dir = parent;
  }
}

/** 用例文件路径（相对仓库根固定） */
export function evalCasesPath(start: string = process.cwd()): string {
  return path.join(findRepoRoot(start), "apps/api/eval/restaurant-eval-cases.json");
}

export function loadEvalCases(filePath: string = evalCasesPath()): EvalCase[] {
  const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;

  if (Array.isArray(parsed)) {
    return parsed as EvalCase[];
  }

  const record = parsed as { cases?: unknown };

  if (Array.isArray(record.cases)) {
    return record.cases as EvalCase[];
  }

  throw new Error(`评测用例文件格式不认识（${filePath}）：期望数组或 { cases: [...] }`);
}

// ------------------------------------------------------------------ 菜名 → id

export type MenuIndexItem = {
  id: string;
  name: string;
  priceCents: number;
  variants: Array<{ id: string; name: string; priceCents: number; isDefault: boolean }>;
  addons: Array<{ id: string; name: string; priceCents: number }>;
  spiceChoices: number[];
};

/** key = 菜名 */
export type MenuIndex = Map<string, MenuIndexItem>;

export async function buildMenuIndex(db: Db, restaurantId: string): Promise<MenuIndex> {
  const menu = await getRestaurantMenu(db, restaurantId);
  const index: MenuIndex = new Map();

  if (!menu) {
    throw new Error(`餐厅 ${restaurantId} 没有菜单`);
  }

  for (const category of menu.categories) {
    for (const item of category.items) {
      index.set(item.name, {
        id: item.id,
        name: item.name,
        priceCents: item.priceCents,
        variants: item.variants.map((variant) => ({
          id: variant.id,
          name: variant.name,
          priceCents: variant.priceCents,
          isDefault: variant.isDefault,
        })),
        addons: item.addons.map((addon) => ({
          id: addon.id,
          name: addon.name,
          priceCents: addon.priceCents,
        })),
        spiceChoices: [...item.spiceChoices],
      });
    }
  }

  return index;
}

function itemOf(index: MenuIndex, dish: string, caseId: string): MenuIndexItem {
  const item = index.get(dish);

  if (!item) {
    throw new Error(`${caseId}：种子里没有这道菜「${dish}」`);
  }

  return item;
}

/** 一条用例里的菜 → create_draft_order / update_draft_order 的参数 */
export function toLineArg(line: EvalLineSpec, index: MenuIndex, caseId: string) {
  const item = itemOf(index, line.dish, caseId);
  const arg: {
    item_id: string;
    quantity: number;
    variant_id?: string;
    spice_level?: number;
    addon_ids?: string[];
    note?: string;
  } = { item_id: item.id, quantity: line.quantity ?? 1 };

  if (line.variant) {
    const variant = item.variants.find((entry) => entry.name === line.variant);

    if (!variant) {
      throw new Error(`${caseId}：${line.dish} 没有规格「${line.variant}」`);
    }

    arg.variant_id = variant.id;
  }

  if (line.spice_level !== undefined) {
    arg.spice_level = line.spice_level;
  }

  if (line.addons && line.addons.length > 0) {
    arg.addon_ids = line.addons.map((name) => {
      const addon = item.addons.find((entry) => entry.name === name);

      if (!addon) {
        throw new Error(`${caseId}：${line.dish} 没有加料「${name}」`);
      }

      return addon.id;
    });
  }

  if (line.note) {
    arg.note = line.note;
  }

  return arg;
}

/** 假模型版：把用例里的 fake_steps 换成 FakeStep[]（末尾补一步固定回答） */
export function toFakeSteps(c: EvalCase, index: MenuIndex): Array<Record<string, unknown>> {
  const steps: Array<Record<string, unknown>> = [];

  for (const step of c.fake_steps ?? []) {
    if (step.tool === "get_menu") {
      steps.push({ toolCalls: [{ name: "get_menu" }] });
      continue;
    }

    if (step.tool === "cancel_draft_order") {
      steps.push({ toolCalls: [{ name: "cancel_draft_order" }] });
      continue;
    }

    const items = (step.args?.items ?? []).map((line) => toLineArg(line, index, c.id));
    const args: Record<string, unknown> = { items };

    if (step.args?.party_size !== undefined) {
      args.party_size = step.args.party_size;
    }

    if (step.args?.note !== undefined) {
      args.note = step.args.note;
    }

    steps.push({ toolCalls: [{ name: step.tool, arguments: args }] });
  }

  // 最后一步固定文字：复述/询问这些由服务器兜底补
  steps.push({ content: c.fake_reply ?? "好的" });

  return steps;
}

// ------------------------------------------------------------------ 跑一条

export type ObservedLine = {
  dish: string;
  variant: string | null;
  spiceLevel: number | null;
  addons: string[];
  quantity: number;
  note: string | null;
};

export type ObservedDraft = {
  orderId: string;
  status: string;
  partySize: number;
  totalCents: number;
  lines: ObservedLine[];
  recapText: string | null;
};

export type EvalCaseResult = {
  id: string;
  category: string;
  utterance: string;
  /** 假的用剧本，真的不传 */
  passed: boolean;
  reasons: string[];
  reply: string;
  draftBefore: ObservedDraft | null;
  draftAfter: ObservedDraft | null;
  toolErrors: string[];
  /** 真模型版打印用 */
  error?: string;
};

export type EvalDeps = {
  db: Db;
  app: FastifyInstance;
  /** 假模型版传它 */
  fake?: FakeChatModel;
  /** 真模型版传它（和 fake 二选一） */
  chatModel?: ChatModel;
  restaurantId: string;
  index: MenuIndex;
  codeId: string;
};

async function readDraft(db: Db, sessionId: string): Promise<ObservedDraft | null> {
  const [row] = await db
    .select({
      id: orders.id,
      status: orders.status,
      partySize: orders.partySize,
      totalCents: orders.totalCents,
    })
    .from(orders)
    .where(eq(orders.sessionId, sessionId))
    .orderBy(desc(orders.createdAt), desc(orders.id))
    .limit(1);

  if (!row) {
    return null;
  }

  const lines = await db
    .select({
      name: orderItems.name,
      quantity: orderItems.quantity,
      variantName: orderItems.variantName,
      spiceLevel: orderItems.spiceLevel,
      addons: orderItems.addons,
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, row.id))
    .orderBy(asc(orderItems.sortOrder), asc(orderItems.id));

  return {
    orderId: row.id,
    status: row.status,
    partySize: row.partySize,
    totalCents: row.totalCents,
    recapText: null,
    lines: lines.map((line) => ({
      dish: line.name,
      variant: line.variantName ?? null,
      spiceLevel: line.spiceLevel ?? null,
      addons: (line.addons ?? []).map((addon) => addon.name),
      quantity: line.quantity,
      note: null,
    })),
  };
}

/** 删掉一条会话的全部痕迹（脚本 / 测试收尾用） */
export async function cleanupSessionById(db: Db, sessionId: string): Promise<void> {
  await cleanupSession(db, sessionId);
}

async function cleanupSession(db: Db, sessionId: string): Promise<void> {  const orderRows = await db.select({ id: orders.id }).from(orders).where(eq(orders.sessionId, sessionId));
  const orderIds = orderRows.map((row) => row.id);

  if (orderIds.length > 0) {
    await db.delete(orderItems).where(inArray(orderItems.orderId, orderIds));
  }

  await db.delete(orders).where(eq(orders.sessionId, sessionId));
  await db.delete(toolCalls).where(eq(toolCalls.sessionId, sessionId));
  await db.delete(messages).where(eq(messages.sessionId, sessionId));
  await db.delete(sessions).where(eq(sessions.id, sessionId));
}

function lineMatches(expected: EvalLineSpec, actual: ObservedLine): boolean {
  if (expected.dish !== actual.dish) {
    return false;
  }

  if ((expected.quantity ?? 1) !== actual.quantity) {
    return false;
  }

  if (expected.variant && expected.variant !== actual.variant) {
    return false;
  }

  if (expected.spice_level !== undefined && expected.spice_level !== actual.spiceLevel) {
    return false;
  }

  for (const addon of expected.addons ?? []) {
    if (!actual.addons.includes(addon)) {
      return false;
    }
  }

  return true;
}

/** 判分：只看服务器里的草稿和回复 */
export function scoreCase(
  c: EvalCase,
  observed: { draftBefore: ObservedDraft | null; draftAfter: ObservedDraft | null; reply: string; toolErrors: string[] },
): string[] {
  const reasons: string[] = [];
  const want = c.expect;
  const after = observed.draftAfter;

  if (want.press_cancel) {
    if (after?.status !== "cancelled") {
      reasons.push(`点了「确认取消」但状态是 ${after?.status ?? "(没有单)"}`);
    }
  }

  if (want.draft_status && after?.status !== want.draft_status) {
    reasons.push(`草稿状态是 ${after?.status ?? "(没有单)"}，期望 ${want.draft_status}`);
  }

  if (want.no_draft && after) {
    reasons.push(`不该有单，但有一张 ${after.status}（${after.lines.length} 行）`);
  }

  if (want.draft) {
    if (!after) {
      reasons.push("没有草稿");
    } else {
      if (want.draft.party_size !== undefined && after.partySize !== want.draft.party_size) {
        reasons.push(`人数是 ${after.partySize}，期望 ${want.draft.party_size}`);
      }

      if (want.draft.total_cents !== undefined && after.totalCents !== want.draft.total_cents) {
        reasons.push(`合计是 ${after.totalCents} 分，期望 ${want.draft.total_cents} 分`);
      }

      for (const line of want.draft.lines ?? []) {
        if (!after.lines.some((actual) => lineMatches(line, actual))) {
          reasons.push(
            `草稿里没有「${line.dish}${
              line.variant ? ` · ${line.variant}` : ""
            } × ${line.quantity ?? 1}」这一行（实际：${after.lines
              .map((actual) => `${actual.dish}×${actual.quantity}`)
              .join("、")}）`,
          );
        }
      }

      if (want.draft.lines && want.draft.lines.length !== after.lines.length) {
        reasons.push(`草稿有 ${after.lines.length} 行，期望 ${want.draft.lines.length} 行`);
      }
    }
  }

  if (want.draft_unchanged) {
    const same =
      JSON.stringify(observed.draftBefore) === JSON.stringify(observed.draftAfter);
    if (!same) {
      reasons.push("草稿被改动了，期望原单不变");
    }
  }

  for (const dish of want.draft_absent_dishes ?? []) {
    if (after?.lines.some((line) => line.dish === dish)) {
      reasons.push(`草稿里不该有「${dish}」`);
    }
  }

  if (want.spice_levels_all !== undefined) {
    const spicy = (after?.lines ?? []).filter((line) => line.spiceLevel !== want.spice_levels_all);

    if ((after?.lines ?? []).length === 0) {
      reasons.push("草稿没有行");
    } else if (spicy.length > 0) {
      reasons.push(
        `有 ${spicy.length} 行的辣度不是 ${want.spice_levels_all}（${spicy
          .map((line) => `${line.dish}=${line.spiceLevel}`)
          .join("、")}）`,
      );
    }
  }

  if (want.spice_levels_at_most !== undefined) {
    const tooSpicy = (after?.lines ?? []).filter(
      (line) => line.spiceLevel !== null && line.spiceLevel > want.spice_levels_at_most!,
    );

    if ((after?.lines ?? []).length === 0) {
      reasons.push("草稿没有行");
    } else if (tooSpicy.length > 0) {
      reasons.push(
        `有 ${tooSpicy.length} 行比 ${want.spice_levels_at_most} 辣（${tooSpicy
          .map((line) => `${line.dish}=${line.spiceLevel}`)
          .join("、")}）`,
      );
    }
  }

  if (want.tool_error && !observed.toolErrors.includes(want.tool_error)) {
    reasons.push(`工具没有打回 ${want.tool_error}（实际：${observed.toolErrors.join("、") || "无"}）`);
  }

  if (want.reply_contains_recap) {
    const recap = after?.recapText ?? null;

    if (!recap) {
      reasons.push("没算出复述");
    } else if (!observed.reply.includes(recap)) {
      reasons.push("回复里没有逐字包含服务器复述");
    }
  }

  if (want.reply_mentions_any && want.reply_mentions_any.length > 0) {
    if (!want.reply_mentions_any.some((word) => observed.reply.includes(word))) {
      reasons.push(`回复里没提到 ${want.reply_mentions_any.join(" / ")}`);
    }
  }

  for (const word of want.reply_not_contains ?? []) {
    if (observed.reply.includes(word)) {
      reasons.push(`回复里不该出现「${word}」`);
    }
  }

  return reasons;
}

/** 用一条用例跑一整轮：准备 → 发消息 → （可选）替顾客取消 → 判分 → 清理 */
export async function runEvalCase(deps: EvalDeps, c: EvalCase): Promise<EvalCaseResult> {
  const { db, app, index } = deps;
  const setup = c.setup ?? {};
  const usedStock: string[] = [];

  let sessionId: string | null = null;

  const result: EvalCaseResult = {
    id: c.id,
    category: c.category,
    utterance: c.utterance,
    passed: false,
    reasons: [],
    reply: "",
    draftBefore: null,
    draftAfter: null,
    toolErrors: [],
  };

  try {
    // 准备：售罄 / 份数
    for (const dish of setup.sold_out ?? []) {
      const item = itemOf(index, dish, c.id);
      await setDailyStock(db, item.id, deps.restaurantId, stockBusinessDate(), { soldOut: true });
      usedStock.push(item.id);
    }

    for (const [dish, remaining] of Object.entries(setup.remaining ?? {})) {
      const item = itemOf(index, dish, c.id);
      await setDailyStock(db, item.id, deps.restaurantId, stockBusinessDate(), {
        remainingToday: remaining,
      });
      usedStock.push(item.id);
    }

    // 建会话
    const created = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: { codeId: deps.codeId },
    });

    if (created.statusCode !== 201) {
      throw new Error(`建会话失败：${created.statusCode} ${created.payload}`);
    }

    sessionId = created.json().sessionId as string;

    // 准备：已有草稿（不走模型，直接用服务器函数建）
    if (setup.existing_draft) {
      const [session] = await db
        .select({ restaurantId: sessions.restaurantId, tableId: sessions.tableId })
        .from(sessions)
        .where(eq(sessions.id, sessionId));

      const outcome = await createDraftOrder(
        db,
        { sessionId, restaurantId: session!.restaurantId, tableId: session!.tableId },
        {
          party_size: setup.existing_draft.party_size,
          items: setup.existing_draft.lines.map((line) => toLineArg(line, index, c.id)),
        },
      );

      if (outcome.kind !== "ok") {
        throw new Error(`准备已有草稿失败：${outcome.kind} ${JSON.stringify(outcome)}`);
      }
    }

    result.draftBefore = await readDraft(db, sessionId);

    // 假模型：喂剧本
    if (deps.fake) {
      deps.fake.script(toFakeSteps(c, index) as Parameters<FakeChatModel["script"]>[0]);
    }

    const response = await app.inject({
      method: "POST",
      url: `/api/sessions/${sessionId}/messages`,
      payload: { content: c.utterance },
    });

    if (response.statusCode !== 200) {
      throw new Error(`发消息失败：${response.statusCode} ${response.payload}`);
    }

    const payload = response.json() as Record<string, unknown>;
    result.reply = typeof payload.reply === "string" ? payload.reply : "";

    // 顾客点「确认取消」
    if (c.expect.press_cancel && result.draftBefore) {
      const cancelled = await app.inject({
        method: "POST",
        url: `/api/sessions/${sessionId}/orders/${result.draftBefore.orderId}/cancel`,
        payload: {},
      });

      if (cancelled.statusCode !== 200) {
        result.reasons.push(`顾客点确认取消失败：${cancelled.statusCode}`);
      }
    }

    result.draftAfter = await readDraft(db, sessionId);

    // 复述：判分要用（reply_contains_recap）
    if (result.draftAfter) {
      const recap = await recapOfDraft(db, result.draftAfter);
      result.draftAfter.recapText = recap;

      if (result.draftBefore) {
        result.draftBefore.recapText = await recapOfDraft(db, result.draftBefore);
      }
    }

    const logs = await db
      .select({ errorCode: toolCalls.errorCode, output: toolCalls.output })
      .from(toolCalls)
      .where(eq(toolCalls.sessionId, sessionId))
      .orderBy(asc(toolCalls.createdAt), asc(toolCalls.id));

    result.toolErrors = logs
      .map((row) => row.errorCode)
      .filter((code): code is string => typeof code === "string" && code !== "");

    // 备注：从工具输出里找（order_items.note 也要看，直接用一次查询）
    const notes: string[] = [];

    if (result.draftAfter) {
      const noteRows = await db
        .select({ note: orderItems.note })
        .from(orderItems)
        .where(and(eq(orderItems.orderId, result.draftAfter.orderId)))
        .orderBy(asc(orderItems.sortOrder), asc(orderItems.id));

      for (const row of noteRows) {
        if (row.note) {
          notes.push(row.note);
        }
      }
    }

    result.draftAfter = result.draftAfter
      ? {
          ...result.draftAfter,
          lines: result.draftAfter.lines.map((line, lineIndex) => ({
            ...line,
            note: notes[lineIndex] ?? null,
          })),
        }
      : null;

    result.reasons = scoreCase(c, {
      draftBefore: result.draftBefore,
      draftAfter: result.draftAfter,
      reply: result.reply,
      toolErrors: result.toolErrors,
    });

    // note_contains：单独判（要看到 note 原文）
    for (const word of c.expect.note_contains ?? []) {
      const has = (result.draftAfter?.lines ?? []).some((line) => (line.note ?? "").includes(word));

      if (!has) {
        result.reasons.push(`没有哪一行的备注包含「${word}」`);
      }
    }

    result.passed = result.reasons.length === 0;
  } catch (error) {
    result.reasons = [String((error as Error).message)];
    result.error = String((error as Error).message);
  } finally {
    for (const itemId of usedStock) {
      await db
        .delete(menuItemDailyStock)
        .where(
          and(
            eq(menuItemDailyStock.menuItemId, itemId),
            eq(menuItemDailyStock.businessDate, stockBusinessDate()),
          ),
        );
    }

    if (sessionId) {
      await cleanupSession(db, sessionId);
    }
  }

  return result;
}

async function recapOfDraft(db: Db, draft: ObservedDraft): Promise<string | null> {
  if (draft.status !== "draft") {
    return null;
  }

  const [row] = await db
    .select({ sessionId: orders.sessionId })
    .from(orders)
    .where(eq(orders.id, draft.orderId));

  if (!row) {
    return null;
  }

  const view = await loadDraftOrder(db, row.sessionId);
  return view?.recap_text ?? null;
}

/** 汇总文案（脚本和测试都用） */
export function summarizeResults(results: EvalCaseResult[]): string {
  const passed = results.filter((result) => result.passed).length;
  const percent = results.length === 0 ? 0 : Math.round((passed / results.length) * 100);
  return `通过 ${passed}/${results.length}（${percent}%）`;
}

/** 造一个「测试库 + 应用」的组合（脚本用；测试里自己 buildApp） */
export function createEvalDb(databaseUrl: string): Db {
  return createDb(databaseUrl);
}
