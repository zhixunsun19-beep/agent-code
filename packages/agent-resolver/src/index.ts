import { agentCodes, agents, restaurants, tables, type Db } from "@agent-code/db";
import { eq } from "drizzle-orm";

export type ResolvedCode = {
  code: string;
  agent: { id: string; name: string };
  restaurant: {
    id: string;
    name: string;
    address: string;
    openingHours: Record<string, string> | null;
    isOpen: boolean;
  };
  table: { id: string; label: string } | null;
};

export type ResolveResult =
  // codeRowId 和 data 并列，不在 data 里面 —— data 是给公开接口的，一个字都不能多
  | { status: "found"; data: ResolvedCode; codeRowId: string }
  | { status: "not_found" }
  | { status: "disabled" };

/**
 * 码的格式：`AC-` 加 6~12 位大写字母或数字。
 *
 * 长度上限放到 12，是因为种子里的停用码 `AC-DISABLED` 有 8 位 —— 只认 6 位的话
 * 它会被当成"格式不对"，就测不到"已停用"这个分支了。
 */
const CODE_PATTERN = /^AC-[A-Z0-9]{6,12}$/;

/**
 * 用 codeId 认码：返回该码对应的助手、餐厅和桌位上下文。
 *
 * 只做只读查询，不改任何数据。格式不对直接短路，不碰数据库。
 */
export async function resolveCode(db: Db, codeId: string): Promise<ResolveResult> {
  if (!CODE_PATTERN.test(codeId)) {
    return { status: "not_found" };
  }

  const [row] = await db
    .select({
      codeRowId: agentCodes.id,
      codeStatus: agentCodes.status,
      agentId: agents.id,
      agentName: agents.name,
      agentStatus: agents.status,
      restaurantId: restaurants.id,
      restaurantName: restaurants.name,
      restaurantAddress: restaurants.address,
      restaurantOpeningHours: restaurants.openingHours,
      restaurantIsOpen: restaurants.isOpen,
      tableId: agents.tableId,
      tableLabel: tables.label,
    })
    .from(agentCodes)
    .innerJoin(agents, eq(agents.id, agentCodes.agentId))
    .innerJoin(restaurants, eq(restaurants.id, agents.restaurantId))
    .leftJoin(tables, eq(tables.id, agents.tableId))
    .where(eq(agentCodes.codeId, codeId));

  if (!row) {
    return { status: "not_found" };
  }

  // 码或助手任一停用，都按停用处理
  if (row.codeStatus === "disabled" || row.agentStatus === "disabled") {
    return { status: "disabled" };
  }

  return {
    status: "found",
    codeRowId: row.codeRowId,
    data: {
      code: codeId,
      agent: { id: row.agentId, name: row.agentName },
      restaurant: {
        id: row.restaurantId,
        name: row.restaurantName,
        address: row.restaurantAddress,
        openingHours: row.restaurantOpeningHours,
        isOpen: row.restaurantIsOpen,
      },
      // tableId 为空就是没挂桌。drizzle 会把 leftJoin 出来的列标成可空，
      // 所以这里两个字段都要一起收窄，否则 label 的类型是 string | null，塞不进 ResolvedCode。
      table:
        row.tableId === null || row.tableLabel === null
          ? null
          : { id: row.tableId, label: row.tableLabel },
    },
  };
}
