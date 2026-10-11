/**
 * 个人资料与记忆（C22b）。
 * 没告诉过的字段保持空。新偏好先问「要我记住吗」，同意才写入。
 */

import {
  personalCompanions,
  personalMemories,
  personalProfile,
  type Db,
} from "@agent-code/db";
import { and, eq } from "drizzle-orm";

import { getPendingMemory, setPendingMemory } from "../assistant/conversation-state";
import type { PersonalTurnAugment } from "../assistant/routes";
import { inferPartySize } from "../assistant/requirements";

export type ProfileCompanion = { id: string; label: string; dietary: string | null };
export type ProfileMemory = { id: string; content: string; created_at: string };

export type ProfileView = {
  display_name: string | null;
  phone: string | null;
  dietary: string | null;
  taste: string | null;
  default_budget_yuan: number | null;
  onboarded: boolean;
  companions: ProfileCompanion[];
  memories: ProfileMemory[];
};

const YES_MEMORY =
  /^(要|好|好的|嗯|记得|记住|要记住|记一下|帮我记)[。.!！~～]*$/;
const NO_MEMORY = /^(不用|不要|别|别记|不用记|算了|不用了)[。.!！~～]*$/;

export function extractPreference(message: string): string | null {
  const matched = message.match(
    /(?:我|咱)(不吃[^，。！？?\s、]{1,12}|不要[^，。！？?\s、]{1,8}|不喜欢[^，。！？?\s、]{1,12}|不能吃[^，。！？?\s、]{1,12})/,
  );
  return matched?.[1] ?? null;
}

export function dietaryFlags(text: string | null | undefined): {
  no_spicy: boolean;
  no_cilantro: boolean;
  vegetarian: boolean;
} {
  const raw = text ?? "";
  return {
    no_spicy: /不吃辣|不要辣|忌辣|不能吃辣/.test(raw),
    no_cilantro: /不吃香菜|不要香菜|忌香菜/.test(raw),
    vegetarian: /素食|不吃肉/.test(raw),
  };
}

function emptyView(): ProfileView {
  return {
    display_name: null,
    phone: null,
    dietary: null,
    taste: null,
    default_budget_yuan: null,
    onboarded: false,
    companions: [],
    memories: [],
  };
}

export async function loadProfile(db: Db, clientId: string): Promise<ProfileView> {
  const [row] = await db
    .select()
    .from(personalProfile)
    .where(eq(personalProfile.clientId, clientId))
    .limit(1);
  const companions = await db
    .select()
    .from(personalCompanions)
    .where(eq(personalCompanions.clientId, clientId));
  const memories = await db
    .select()
    .from(personalMemories)
    .where(eq(personalMemories.clientId, clientId));

  if (!row && companions.length === 0 && memories.length === 0) return emptyView();

  return {
    display_name: row?.displayName ?? null,
    phone: row?.phone ?? null,
    dietary: row?.dietary ?? null,
    taste: row?.taste ?? null,
    default_budget_yuan: row?.defaultBudgetYuan ?? null,
    onboarded: row?.onboarded ?? false,
    companions: companions.map((item) => ({
      id: item.id,
      label: item.label,
      dietary: item.dietary,
    })),
    memories: memories.map((item) => ({
      id: item.id,
      content: item.content,
      created_at: item.createdAt.toISOString(),
    })),
  };
}

function blankToNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export async function saveProfile(
  db: Db,
  clientId: string,
  input: {
    display_name?: string | null;
    phone?: string | null;
    dietary?: string | null;
    taste?: string | null;
    default_budget_yuan?: number | null;
    onboarded?: boolean;
    companions?: Array<{ label?: string | null; dietary?: string | null }>;
  },
): Promise<ProfileView> {
  const displayName = blankToNull(input.display_name);
  const phone = blankToNull(input.phone);
  const dietary = blankToNull(input.dietary);
  const taste = blankToNull(input.taste);
  const budget =
    typeof input.default_budget_yuan === "number" && input.default_budget_yuan > 0
      ? Math.round(input.default_budget_yuan)
      : null;

  const [existing] = await db
    .select()
    .from(personalProfile)
    .where(eq(personalProfile.clientId, clientId))
    .limit(1);

  if (existing) {
    await db
      .update(personalProfile)
      .set({
        displayName,
        phone,
        dietary,
        taste,
        defaultBudgetYuan: budget,
        onboarded: input.onboarded ?? existing.onboarded,
        updatedAt: new Date(),
      })
      .where(eq(personalProfile.id, existing.id));
  } else {
    await db.insert(personalProfile).values({
      clientId,
      displayName,
      phone,
      dietary,
      taste,
      defaultBudgetYuan: budget,
      onboarded: input.onboarded ?? false,
    });
  }

  if (Array.isArray(input.companions)) {
    await db.delete(personalCompanions).where(eq(personalCompanions.clientId, clientId));
    const rows = input.companions
      .map((item) => ({
        clientId,
        label: blankToNull(item.label),
        dietary: blankToNull(item.dietary),
      }))
      .filter((item): item is { clientId: string; label: string; dietary: string | null } =>
        Boolean(item.label),
      );
    if (rows.length > 0) {
      await db.insert(personalCompanions).values(rows);
    }
  }

  return loadProfile(db, clientId);
}

export async function deleteMemory(db: Db, clientId: string, memoryId: string): Promise<boolean> {
  const removed = await db
    .delete(personalMemories)
    .where(and(eq(personalMemories.id, memoryId), eq(personalMemories.clientId, clientId)))
    .returning();
  return removed.length > 0;
}

export async function deleteCompanion(
  db: Db,
  clientId: string,
  companionId: string,
): Promise<boolean> {
  const removed = await db
    .delete(personalCompanions)
    .where(and(eq(personalCompanions.id, companionId), eq(personalCompanions.clientId, clientId)))
    .returning();
  return removed.length > 0;
}

function alreadyKnown(content: string, profile: ProfileView): boolean {
  if (profile.dietary && profile.dietary.includes(content)) return true;
  if (profile.taste && profile.taste.includes(content)) return true;
  return profile.memories.some(
    (item) => item.content === content || item.content.includes(content),
  );
}

function messageHasBudget(message: string): boolean {
  return /预算\s*\d+|\d+\s*元/.test(message);
}

function looksLikeOuting(message: string): boolean {
  return /吃饭|看电影|约会|影院|餐厅|预算|开场|场次/.test(message);
}

function companionSentence(label: string, flags: ReturnType<typeof dietaryFlags>): string | null {
  if (flags.no_spicy && (label === "女朋友" || label === "她")) {
    return "按你资料里她不吃辣排的";
  }
  if (flags.no_spicy) return `按你资料里${label}不吃辣排的`;
  if (flags.no_cilantro && (label === "女朋友" || label === "她")) {
    return "按你资料里她不吃香菜排的";
  }
  if (flags.no_cilantro) return `按你资料里${label}不吃香菜排的`;
  if (flags.vegetarian) return `按你资料里${label}吃素排的`;
  return null;
}

export async function preparePersonalTurn(
  db: Db,
  clientId: string,
  input: {
    message: string;
    conversationId: string;
    /** 同一对话里之前的话；提到过的同伴，后面追问（「行」「换成 9 点后」）也按她的忌口排 */
    history?: Array<{ role: "user" | "assistant"; content: string }>;
  },
): Promise<PersonalTurnAugment | null> {
  const profile = await loadProfile(db, clientId);
  const pending = getPendingMemory(input.conversationId);
  const text = input.message.trim();

  if (pending && YES_MEMORY.test(text)) {
    // 只有库里真写进一行，才说「记下了」
    const saved = await db
      .insert(personalMemories)
      .values({ clientId, content: pending })
      .returning({ id: personalMemories.id });
    setPendingMemory(input.conversationId, null);
    if (saved.length === 0) {
      return { shortCircuitReply: "这条没记上，你可以到「我的资料 → 记住的事」里手动加。" };
    }
    return { shortCircuitReply: `记下了：${pending}。在「我的资料 → 记住的事」里能看到。` };
  }
  if (pending && NO_MEMORY.test(text)) {
    setPendingMemory(input.conversationId, null);
    return { shortCircuitReply: "好，这条我不记。" };
  }

  const preference = extractPreference(text);
  let replyNote: string | null = null;
  if (preference && !alreadyKnown(preference, profile)) {
    setPendingMemory(input.conversationId, preference);
    const ask = `要我记住「${preference}」吗？`;
    if (!looksLikeOuting(text)) {
      return { shortCircuitReply: ask };
    }
    replyNote = ask;
  }

  const overrides: NonNullable<PersonalTurnAugment["overrides"]> = {};
  const notes: string[] = [];
  const owner = dietaryFlags(`${profile.dietary ?? ""} ${profile.memories.map((m) => m.content).join(" ")}`);
  if (owner.no_spicy) overrides.no_spicy = true;
  if (owner.no_cilantro) overrides.no_cilantro = true;
  if (owner.vegetarian) overrides.vegetarian = true;

  const earlierUserText = (input.history ?? [])
    .filter((turn) => turn.role === "user")
    .map((turn) => turn.content)
    .join("\n");
  const mentioned = profile.companions.filter(
    (item) => text.includes(item.label) || earlierUserText.includes(item.label),
  );
  const mentionedNow = profile.companions.filter((item) => text.includes(item.label));
  for (const companion of mentioned) {
    const flags = dietaryFlags(companion.dietary);
    if (flags.no_spicy) overrides.no_spicy = true;
    if (flags.no_cilantro) overrides.no_cilantro = true;
    if (flags.vegetarian) overrides.vegetarian = true;
    const sentence = companionSentence(companion.label, flags);
    if (sentence) notes.push(sentence);
  }

  // 人数只在本句点名同伴时推断，避免追问里把用户改过的人数又改回去
  if (mentionedNow.length > 0 && inferPartySize(text) == null) {
    overrides.party_size =
      mentionedNow.length + 1 > 20 ? 20 : Math.max(2, mentionedNow.length + 1);
  }

  if (!messageHasBudget(text) && profile.default_budget_yuan && profile.default_budget_yuan > 0) {
    overrides.budget_yuan = profile.default_budget_yuan;
  }

  const joined = [...notes, replyNote].filter(Boolean).join("\n");
  const contact = profile.display_name
    ? { name: profile.display_name, phone: profile.phone ?? "" }
    : null;
  if (Object.keys(overrides).length === 0 && !joined && !contact) return null;
  return {
    overrides: Object.keys(overrides).length > 0 ? overrides : null,
    replyNote: joined || null,
    contact,
  };
}
