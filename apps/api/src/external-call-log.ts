import { externalCalls, type Db } from "@agent-code/db";

import { maskPhonesInValue } from "./phone-mask";

export type ExternalCallResult = "success" | "rejected" | "error";

export type LogExternalCallInput = {
  clientId: string | null;
  agentId: string | null;
  skill: string;
  args: unknown;
  result: ExternalCallResult;
  rejectReason?: string | null;
  durationMs?: number | null;
  /** 请求头 X-Trace-Id；可空 */
  traceId?: string | null;
};

export async function logExternalCall(db: Db, input: LogExternalCallInput): Promise<void> {
  await db.insert(externalCalls).values({
    clientId: input.clientId,
    agentId: input.agentId,
    skill: input.skill,
    arguments: maskPhonesInValue(input.args ?? {}) as unknown,
    result: input.result,
    rejectReason: input.rejectReason ?? null,
    durationMs: input.durationMs ?? null,
    traceId: input.traceId ?? null,
  });
}
