/**
 * 规划对话落库：进程内状态（条件、上一轮方案、已生成的方案页）+ 给前端恢复用的聊天记录。
 * 只存助理侧数据；按凭证隔离，别人的对话编号读不到也写不进。
 */

import { plannerConversations, type Db } from "@agent-code/db";
import { and, eq, sql } from "drizzle-orm";

import {
  exportConversationState,
  importConversationState,
  type PersistedConversationState,
} from "./conversation-state";

export type StoredChatMessage = {
  role: "user" | "assistant";
  content: string;
  at: string;
  /** 这一轮新出的方案卡片（前端刷新后照样渲染） */
  options?: unknown[];
  plan_url?: string | null;
};

const MAX_MESSAGES = 80;

export type LoadedConversation = {
  id: string;
  messages: StoredChatMessage[];
  state: Partial<PersistedConversationState>;
  updatedAt: Date;
};

export async function loadStoredConversation(
  db: Db,
  conversationId: string,
  clientId: string,
): Promise<LoadedConversation | null> {
  const [row] = await db
    .select()
    .from(plannerConversations)
    .where(
      and(eq(plannerConversations.id, conversationId), eq(plannerConversations.clientId, clientId)),
    )
    .limit(1);
  if (!row) return null;
  return {
    id: row.id,
    messages: Array.isArray(row.messages) ? (row.messages as StoredChatMessage[]) : [],
    state: (row.state ?? {}) as Partial<PersistedConversationState>,
    updatedAt: row.updatedAt,
  };
}

/** 进程里没有这段对话时从库里恢复状态；返回存下的聊天记录 */
export async function hydrateConversation(
  db: Db,
  conversationId: string,
  clientId: string,
): Promise<StoredChatMessage[]> {
  const loaded = await loadStoredConversation(db, conversationId, clientId);
  if (!loaded) return [];
  importConversationState(conversationId, loaded.state);
  return loaded.messages;
}

/** 本轮结束：存状态，追加这轮的一问一答 */
export async function persistConversation(
  db: Db,
  conversationId: string,
  clientId: string,
  append: StoredChatMessage[],
): Promise<void> {
  const state = exportConversationState(conversationId) ?? {};
  const appendJson = JSON.stringify(append);
  const stateJson = JSON.stringify(state);
  await db
    .insert(plannerConversations)
    .values({ id: conversationId, clientId, state, messages: append })
    .onConflictDoUpdate({
      target: plannerConversations.id,
      set: {
        state: sql`${stateJson}::jsonb`,
        // 只保留最近 MAX_MESSAGES 条
        messages: sql`(
          select coalesce(jsonb_agg(m order by ord), '[]'::jsonb) from (
            select m, ord from jsonb_array_elements(${plannerConversations.messages} || ${appendJson}::jsonb)
              with ordinality as t(m, ord)
            order by ord desc limit ${MAX_MESSAGES}
          ) kept
        )`,
        updatedAt: new Date(),
      },
      setWhere: eq(plannerConversations.clientId, clientId),
    });
}
