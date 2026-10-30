/**
 * C28d：商场后台批量导入「通用薄店家」。
 *
 * 流程：粘一张表（CSV / TSV / JSON 行）→ 预览（逐行标错）→ 确认写入。
 * 规矩：
 * - 一次最多 100 行；
 * - 只建 generic：从不更新 / 删除任何已有店（餐厅、影院、已有 generic 都不动）；
 * - 幂等：同一商场里「店名（归一化后）」已存在就跳过，所以同一批导两次不会出现重复店；
 * - 外链只认 http/https（复用 external-url.ts），javascript: / data: 等一律拒；
 * - 店家填的文字当数据存；像指令的句子在写入前丢掉，不当指令。
 * 要 ADMIN_TOKEN（挂在后台 scope 里，和其他商场接口一样）。
 */

import {
  agents,
  cinemas,
  genericMerchants,
  malls,
  organizations,
  restaurants,
  type Db,
} from "@agent-code/db";
import { and, asc, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { resolveActiveMallId } from "./active-mall";
import { normalizeMiniappUrl } from "./external-url";
import { dropInjectionText } from "./shop-faq";
import { MINIAPP_DOMAIN_ALLOWLIST } from "./shop-onboard-rules";

export const IMPORT_MAX_ROWS = 100;
const MAX_TEXT_CHARS = 200_000;

export type ImportRowInput = {
  name?: unknown;
  floor?: unknown;
  tags?: unknown;
  description?: unknown;
  external_url?: unknown;
  unit_number?: unknown;
  floor_note?: unknown;
};

export type ImportRowData = {
  name: string;
  floor: number | null;
  tags: string[];
  description: string;
  external_url: string | null;
  unit_number: string | null;
};

export type ImportRowStatus = "new" | "exists" | "update" | "error";

export type ImportRowResult = {
  /** 第几行数据（不含表头，从 1 开始） */
  row: number;
  status: ImportRowStatus;
  errors: string[];
  error_messages: string[];
  /** 用户填的店名原样（去首尾空白、最多 100 字）；出错行 data 为空时界面靠它显示店名 */
  input_name: string;
  data: ImportRowData | null;
};

export const IMPORT_ERROR_MESSAGES: Record<string, string> = {
  name_required: "店名不能为空",
  name_too_long: "店名超过 100 字",
  name_invalid: "店名里不能有换行或控制字符",
  floor_invalid: "楼层要是整数（-10 ~ 200）",
  tag_invalid: "标签里不能有换行或控制字符",
  description_invalid: "简介里不能有控制字符",
  unit_number_invalid: "铺位号里不能有换行或控制字符",
  tags_too_many: "标签超过 20 个",
  tag_too_long: "有标签超过 40 字",
  description_too_long: "简介超过 1000 字",
  external_url_invalid: "链接不在允许范围：外链只允许 https，且限微信、抖音、美团、淘宝官方域名（http / https 以外一律拒绝）",
  unit_number_too_long: "铺位号超过 160 字",
  duplicate_in_batch: "和本批里前面的店重名",
  name_taken_by_non_generic: "商场里已有同名的餐厅 / 影院，导入不会改它",
  shop_not_in_mall: "本商场没有这家通用店，批量改楼层不会新建",
};

/** C38a：铺位 / 楼层备注（未核来源）可比店主开通的 40 字位置更长 */
export const FLOOR_UNIT_MAX_CHARS = 160;
export const FLOOR_UNVERIFIED_FALLBACK = "未核 · 来源：Phase23 清单";

/** 店名归一化：全角半角统一、去首尾空白、折叠空白、转小写 —— 去重 key */
export function normalizeShopName(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

/* ---------------- 解析粘贴的表格 ---------------- */

/** 简易 CSV / TSV 解析：支持双引号、"" 转义、引号内换行 */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell === "") {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(cell);
      cell = "";
      rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  rows.push(row);
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

const HEADER_ALIASES: Record<string, keyof ImportRowData> = {
  店名: "name",
  名称: "name",
  name: "name",
  楼层: "floor",
  floor: "floor",
  标签: "tags",
  tags: "tags",
  tag: "tags",
  简介: "description",
  介绍: "description",
  description: "description",
  外链: "external_url",
  链接: "external_url",
  external_url: "external_url",
  url: "external_url",
  铺位: "unit_number",
  铺位号: "unit_number",
  unit_number: "unit_number",
  楼层备注: "unit_number",
  floor_note: "unit_number",
};

const DEFAULT_COLUMNS: Array<keyof ImportRowData> = [
  "name",
  "floor",
  "tags",
  "description",
  "external_url",
];

/** 导出时给公式开头的格子前面补 '，导入时再去掉 */
function unescapeCsvCell(value: string): string {
  return /^'[=+\-@]/.test(value) ? value.slice(1) : value;
}

export type ParsedImportText = { ok: true; rows: ImportRowInput[] } | { ok: false; error: string };

/** 把粘贴的文本变成行对象；有表头按表头认列，没表头按 店名,楼层,标签,简介,外链 的顺序 */
export function parseImportText(raw: string): ParsedImportText {
  const text = raw.replace(/^\uFEFF/, "");
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = firstLine.includes("\t") ? "\t" : ",";
  const table = parseDelimited(text, delimiter);
  if (table.length === 0) {
    return { ok: true, rows: [] };
  }
  const head = (table[0] ?? []).map((c) => c.trim().replace(/^\uFEFF/, "").toLowerCase());
  // 表头：有「店名」列，且至少 2 列是已知列名（或只有「店名」一列）。
  // （避免把一家店的简介恰好叫「简介」误当表头）
  const aliasCount = head.filter((c) => c in HEADER_ALIASES).length;
  const hasNameColumn = head.some((c) => HEADER_ALIASES[c] === "name");
  const looksLikeHeader = hasNameColumn && (aliasCount >= 2 || head.length === 1);
  let columns: Array<keyof ImportRowData | null>;
  let body = table;
  if (looksLikeHeader) {
    columns = head.map((c) => HEADER_ALIASES[c] ?? null);
    body = table.slice(1);
    if (!columns.includes("name")) {
      return { ok: false, error: "missing_name_column" };
    }
  } else {
    columns = DEFAULT_COLUMNS;
  }
  const rows: ImportRowInput[] = body.map((cells) => {
    const row: Record<string, unknown> = {};
    columns.forEach((column, index) => {
      if (column && cells[index] !== undefined) {
        row[column] = unescapeCsvCell(cells[index] as string);
      }
    });
    return row as ImportRowInput;
  });
  return { ok: true, rows };
}

/* ---------------- 校验 ---------------- */

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
/** 简介允许普通换行 / 制表，其余控制字符一律拒 */
const CONTROL_CHARS_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/;

function splitTags(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((t) => String(t).trim()).filter(Boolean);
  }
  if (typeof value !== "string") return [];
  return value
    .split(/[、,，;；|]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/** 纯函数：校验并规范化一行（不碰库；店名重复 / 已存在由 classifyRows 判） */
export function validateImportRow(input: ImportRowInput): { data: ImportRowData | null; errors: string[] } {
  const errors: string[] = [];
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) errors.push("name_required");
  else if ([...name].length > 100) errors.push("name_too_long");
  else if (CONTROL_CHARS.test(name)) errors.push("name_invalid");

  let floor: number | null = null;
  if (input.floor !== undefined && input.floor !== null && String(input.floor).trim() !== "") {
    const text = String(input.floor).trim();
    if (text === "未核" || text === FLOOR_UNVERIFIED_FALLBACK) {
      floor = null;
    } else {
      const n = Number(text);
      if (!/^-?\d+$/.test(text) || !Number.isInteger(n) || n < -10 || n > 200) {
        errors.push("floor_invalid");
      } else {
        floor = n;
      }
    }
  }

  const tags = [...new Set(splitTags(input.tags))];
  if (tags.length > 20) errors.push("tags_too_many");
  if (tags.some((t) => [...t].length > 40)) errors.push("tag_too_long");
  if (tags.some((t) => CONTROL_CHARS.test(t))) errors.push("tag_invalid");

  let description = typeof input.description === "string" ? input.description.trim() : "";
  if ([...description].length > 1000) errors.push("description_too_long");
  else if (CONTROL_CHARS_TEXT.test(description)) errors.push("description_invalid");
  else description = dropInjectionText(description);

  const urlRaw = typeof input.external_url === "string" ? input.external_url.trim() : input.external_url;
  const url = normalizeMiniappUrl(urlRaw === undefined ? null : urlRaw, MINIAPP_DOMAIN_ALLOWLIST);
  if (!url.ok) errors.push("external_url_invalid");

  const unitRaw =
    typeof input.unit_number === "string"
      ? input.unit_number
      : typeof input.floor_note === "string"
        ? input.floor_note
        : "";
  const unit = unitRaw.trim();
  if ([...unit].length > FLOOR_UNIT_MAX_CHARS) errors.push("unit_number_too_long");
  else if (CONTROL_CHARS.test(unit)) errors.push("unit_number_invalid");

  if (errors.length > 0) {
    return { data: null, errors };
  }
  return {
    errors,
    data: {
      name,
      floor,
      tags,
      description,
      external_url: url.ok ? url.url : null,
      unit_number: unit || (floor === null ? FLOOR_UNVERIFIED_FALLBACK : null),
    },
  };
}

export type ExistingShops = {
  /** 归一化店名 → 该商场里已有的类型 */
  byName: Map<string, "generic" | "restaurant" | "cinema">;
  /** 本商场已有 generic：覆盖/更新时用 */
  genericByName: Map<string, { genericId: string; agentId: string }>;
};

export type ClassifyOptions = {
  /** upsert：本商场已有 generic 标为 update（覆盖资料）；默认 exists 跳过 */
  upsert?: boolean;
  /** C38a：只改本商场已有店的楼层/铺位，不新建、不改简介外链 */
  floors?: boolean;
};

/** 出错行也要看得见用户填的店名：去控制字符、截 100 字 */
function displayInputName(value: unknown): string {
  const text = typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").trim() : "";
  return [...text].slice(0, 100).join("");
}

/** 逐行分类：error / exists（已有 generic，跳过）/ update（覆盖本商场店）/ new */
export function classifyRows(
  inputs: ImportRowInput[],
  existing: ExistingShops,
  options: ClassifyOptions = {},
): ImportRowResult[] {
  const seen = new Set<string>();
  return inputs.map((input, index) => {
    const { data, errors } = validateImportRow(input);
    const result: ImportRowResult = {
      row: index + 1,
      status: "new",
      errors: [...errors],
      error_messages: [],
      input_name: displayInputName(input.name),
      data,
    };
    if (data) {
      const key = normalizeShopName(data.name);
      if (seen.has(key)) {
        result.errors.push("duplicate_in_batch");
      } else {
        seen.add(key);
        const kind = existing.byName.get(key);
        if (options.floors) {
          if (kind === "generic") {
            result.status = "update";
          } else if (kind) {
            result.errors.push("name_taken_by_non_generic");
          } else {
            result.errors.push("shop_not_in_mall");
          }
        } else if (kind === "generic") {
          result.status = options.upsert ? "update" : "exists";
        } else if (kind) {
          result.errors.push("name_taken_by_non_generic");
        }
      }
    }
    if (result.errors.length > 0) {
      result.status = "error";
    }
    result.error_messages = result.errors.map((e) => IMPORT_ERROR_MESSAGES[e] ?? e);
    return result;
  });
}

export function summarize(results: ImportRowResult[]): {
  total: number;
  new: number;
  exists: number;
  update: number;
  error: number;
} {
  return {
    total: results.length,
    new: results.filter((r) => r.status === "new").length,
    exists: results.filter((r) => r.status === "exists").length,
    update: results.filter((r) => r.status === "update").length,
    error: results.filter((r) => r.status === "error").length,
  };
}

/* ---------------- CSV 导出 ---------------- */

/** CSV 单元格：双引号转义；以 = + - @ 开头的文本前补 '，防止 Excel 把它当公式 */
export function csvCell(value: string, opts: { textColumn?: boolean } = {}): string {
  let v = value;
  if (opts.textColumn !== false && /^[=+\-@\t\r]/.test(v)) {
    v = `'${v}`;
  }
  return /[",\n\r\t]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export const EXPORT_HEADER = ["店名", "楼层", "标签", "简介", "外链", "铺位"];

export function buildExportCsv(
  rows: Array<{
    name: string;
    floor: number | null;
    tags: string[];
    description: string;
    external_url: string | null;
    unit_number?: string | null;
  }>,
): string {
  const lines = [EXPORT_HEADER.join(",")];
  for (const row of rows) {
    lines.push(
      [
        csvCell(row.name),
        row.floor === null ? "" : String(row.floor),
        csvCell(row.tags.join("、")),
        csvCell(row.description),
        csvCell(row.external_url ?? ""),
        csvCell(row.unit_number ?? ""),
      ].join(","),
    );
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

/* ---------------- 路由 ---------------- */

type ImportBody = {
  text?: string;
  rows?: ImportRowInput[];
  mall_id?: string;
  /** insert（默认）跳过已有 generic；upsert 覆盖本商场同名 generic；floors 只改楼层/铺位 */
  mode?: "insert" | "upsert" | "floors";
};

async function resolveRows(
  body: ImportBody,
): Promise<{ ok: true; rows: ImportRowInput[] } | { ok: false; status: number; error: string }> {
  let rows: ImportRowInput[];
  if (typeof body.text === "string") {
    const parsed = parseImportText(body.text);
    if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };
    rows = parsed.rows;
  } else if (Array.isArray(body.rows)) {
    rows = body.rows;
  } else {
    return { ok: false, status: 400, error: "rows_or_text_required" };
  }
  if (rows.length === 0) return { ok: false, status: 400, error: "no_rows" };
  if (rows.length > IMPORT_MAX_ROWS) return { ok: false, status: 400, error: "too_many_rows" };
  return { ok: true, rows };
}

type DbOrTx = Pick<Db, "select">;

async function loadExistingShops(db: DbOrTx, mallId: string): Promise<ExistingShops> {
  const rows = await db
    .select({
      agentId: agents.id,
      businessType: agents.businessType,
      restaurantName: restaurants.name,
      cinemaName: cinemas.name,
      genericId: genericMerchants.id,
      genericName: genericMerchants.name,
    })
    .from(agents)
    .leftJoin(restaurants, eq(restaurants.id, agents.restaurantId))
    .leftJoin(cinemas, eq(cinemas.id, agents.cinemaId))
    .leftJoin(genericMerchants, eq(genericMerchants.id, agents.genericMerchantId))
    .where(and(eq(agents.mallId, mallId), eq(agents.kind, "venue")));
  const byName = new Map<string, "generic" | "restaurant" | "cinema">();
  const genericByName = new Map<string, { genericId: string; agentId: string }>();
  for (const row of rows) {
    if (row.businessType === "generic" && row.genericName && row.genericId) {
      const key = normalizeShopName(row.genericName);
      byName.set(key, "generic");
      genericByName.set(key, { genericId: row.genericId, agentId: row.agentId });
    } else if (row.businessType === "restaurant" && row.restaurantName) {
      byName.set(normalizeShopName(row.restaurantName), "restaurant");
    } else if (row.businessType === "cinema" && row.cinemaName) {
      byName.set(normalizeShopName(row.cinemaName), "cinema");
    }
  }
  return { byName, genericByName };
}

const importBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    text: { type: "string", maxLength: MAX_TEXT_CHARS },
    rows: { type: "array", maxItems: IMPORT_MAX_ROWS + 1, items: { type: "object" } },
    mall_id: { type: "string", format: "uuid" },
    mode: { type: "string", enum: ["insert", "upsert", "floors"] },
  },
};

export function registerMallImportRoutes(scope: FastifyInstance, db: Db): void {
  async function requireMall(mallId: string | undefined): Promise<string | null> {
    const id = mallId ?? resolveActiveMallId();
    const [row] = await db.select({ id: malls.id }).from(malls).where(eq(malls.id, id)).limit(1);
    return row?.id ?? null;
  }

  /** 预览：只看不写 */
  scope.post<{ Body: ImportBody }>(
    "/mall/generic-merchants/import/preview",
    { schema: { body: importBodySchema } },
    async (request, reply) => {
      const mallId = await requireMall(request.body.mall_id);
      if (!mallId) {
        reply.code(400).send({ error: "mall_not_found" });
        return;
      }
      const resolved = await resolveRows(request.body);
      if (!resolved.ok) {
        reply.code(resolved.status).send({ error: resolved.error, max_rows: IMPORT_MAX_ROWS });
        return;
      }
      const existing = await loadExistingShops(db, mallId);
      const results = classifyRows(resolved.rows, existing, {
        upsert: request.body.mode === "upsert",
        floors: request.body.mode === "floors",
      });
      reply.send({ mall_id: mallId, max_rows: IMPORT_MAX_ROWS, summary: summarize(results), rows: results });
    },
  );

  /** 确认：重新校验一遍（不信任预览），只写 status=new 的行；整批在一个事务里，并按商场加锁防并发重复 */
  scope.post<{ Body: ImportBody }>(
    "/mall/generic-merchants/import/confirm",
    { schema: { body: importBodySchema } },
    async (request, reply) => {
      const mallId = await requireMall(request.body.mall_id);
      if (!mallId) {
        reply.code(400).send({ error: "mall_not_found" });
        return;
      }
      const resolved = await resolveRows(request.body);
      if (!resolved.ok) {
        reply.code(resolved.status).send({ error: resolved.error, max_rows: IMPORT_MAX_ROWS });
        return;
      }
      const [org] = await db.select({ id: organizations.id }).from(organizations).limit(1);
      if (!org) {
        reply.code(500).send({ error: "organization_missing" });
        return;
      }

      const outcome = await db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`mall-import:${mallId}`}))`);
        const existing = await loadExistingShops(tx, mallId);
        const upsert = request.body.mode === "upsert";
        const floorsOnly = request.body.mode === "floors";
        const results = classifyRows(resolved.rows, existing, { upsert, floors: floorsOnly });
        const created: Array<{ row: number; agent_id: string; name: string }> = [];
        const updated: Array<{ row: number; agent_id: string; name: string }> = [];
        for (const result of results) {
          if (!result.data) continue;
          const data = result.data;
          if (result.status === "update") {
            const key = normalizeShopName(data.name);
            const ids = existing.genericByName.get(key);
            if (!ids) continue;
            const now = new Date();
            if (!floorsOnly) {
              await tx
                .update(genericMerchants)
                .set({
                  description: data.description,
                  externalUrl: data.external_url,
                  updatedAt: now,
                })
                .where(eq(genericMerchants.id, ids.genericId));
            }
            await tx
              .update(agents)
              .set(
                floorsOnly
                  ? {
                      floor: data.floor,
                      unitNumber: data.unit_number,
                      updatedAt: now,
                    }
                  : {
                      floor: data.floor,
                      unitNumber: data.unit_number,
                      tags: data.tags,
                      name: `${data.name} Agent`,
                      updatedAt: now,
                    },
              )
              .where(eq(agents.id, ids.agentId));
            updated.push({ row: result.row, agent_id: ids.agentId, name: data.name });
            continue;
          }
          if (result.status !== "new" || floorsOnly) continue;
          const [shop] = await tx
            .insert(genericMerchants)
            .values({
              organizationId: org.id,
              name: data.name,
              address: "",
              description: data.description,
              externalUrl: data.external_url,
              openingHours: { "mon-sun": "10:00-22:00" },
              isOpen: true,
              // C33a：管理员批量导入沿用老行为（导入即上架）
              isPublished: true,
              publishedAt: new Date(),
              reviewStatus: "published",
            })
            .returning({ id: genericMerchants.id });
          if (!shop) throw new Error("create_failed");
          const [agent] = await tx
            .insert(agents)
            .values({
              restaurantId: null,
              cinemaId: null,
              genericMerchantId: shop.id,
              mallId,
              tableId: null,
              name: `${data.name} Agent`,
              kind: "venue",
              businessType: "generic",
              status: "active",
              floor: data.floor,
              unitNumber: data.unit_number,
              tags: data.tags,
              discoverableInMall: true,
              category: "其他",
              avatarIcon: null,
            })
            .returning({ id: agents.id });
          if (!agent) throw new Error("create_failed");
          created.push({ row: result.row, agent_id: agent.id, name: data.name });
        }
        return { results, created, updated };
      });

      reply.code(201).send({
        mall_id: mallId,
        summary: {
          ...summarize(outcome.results),
          created: outcome.created.length,
          updated: outcome.updated.length,
        },
        created: outcome.created,
        updated: outcome.updated,
        rows: outcome.results,
      });
    },
  );

  /** 导出指定商场（默认启用商场）的 generic 店 CSV。insert 模式再导入会跳过已有店；upsert 会覆盖本商场同名店。 */
  scope.get<{ Querystring: { mall_id?: string } }>(
    "/mall/generic-merchants/export.csv",
    {
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { mall_id: { type: "string", format: "uuid" } },
        },
      },
    },
    async (request, reply) => {
      const mallId = await requireMall(request.query.mall_id);
      if (!mallId) {
        reply.code(400).send({ error: "mall_not_found" });
        return;
      }
      const rows = await db
        .select({
          name: genericMerchants.name,
          description: genericMerchants.description,
          externalUrl: genericMerchants.externalUrl,
          floor: agents.floor,
          tags: agents.tags,
          unitNumber: agents.unitNumber,
        })
        .from(agents)
        .innerJoin(genericMerchants, eq(genericMerchants.id, agents.genericMerchantId))
        .where(
          and(eq(agents.mallId, mallId), eq(agents.kind, "venue"), eq(agents.businessType, "generic")),
        )
        .orderBy(asc(genericMerchants.name));
      const csv = buildExportCsv(
        rows.map((r) => ({
          name: r.name,
          floor: r.floor,
          tags: r.tags ?? [],
          description: r.description,
          external_url: r.externalUrl,
          unit_number: r.unitNumber,
        })),
      );
      reply
        .header("content-type", "text/csv; charset=utf-8")
        .header("content-disposition", 'attachment; filename="generic-merchants.csv"')
        .header("cache-control", "no-store")
        .send(csv);
    },
  );
}
