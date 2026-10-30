"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

import { AgentAvatar } from "./AgentAvatar";
import { ShopOnboardForm } from "./ShopOnboardForm";
import { LOGO_ACCEPT, compressLogo } from "../lib/image-compress";
import { useAgentStatuses } from "../lib/useAgentStatuses";
import { clearStoredToken, readStoredToken, writeStoredToken } from "../lib/orders";

type Mall = {
  id: string;
  name: string;
  address: string;
  opening_hours: Record<string, string> | null;
  description: string;
  is_enabled: boolean;
  agent_id?: string | null;
  walking_config: {
    same_floor_minutes: number;
    per_floor_minutes: number;
  };
};

type Merchant = {
  agent_id: string;
  business_type: "restaurant" | "cinema" | "generic";
  shop_name: string;
  mall_id: string | null;
  floor: number | null;
  unit_number: string | null;
  tags: string[];
  discoverable_in_mall: boolean;
  category: string;
  avatar_icon: string | null;
  avatar_url: string | null;
  external_url?: string | null;
  description?: string;
  mobile_entries?: Array<{ url?: string; verified?: boolean; search_hint?: string }>;
};

const AVATAR_OPTIONS = ["餐厅", "影院", "商场", "其他"] as const;

/** C28d：批量导入预览里的一行 */
type ImportPreviewRow = {
  row: number;
  status: "new" | "exists" | "update" | "error";
  errors: string[];
  error_messages: string[];
  input_name?: string;
  data: { name: string; floor: number | null; tags: string[]; external_url: string | null } | null;
};

type ImportSummary = {
  total: number;
  new: number;
  exists: number;
  update?: number;
  error: number;
  created?: number;
  updated?: number;
};

const IMPORT_MAX_ROWS = 100;
const IMPORT_STATUS_LABEL: Record<ImportPreviewRow["status"], string> = {
  new: "将新增",
  exists: "已存在（跳过）",
  update: "将更新（本商场）",
  error: "有错（不写入）",
};

function hoursToText(hours: Record<string, string> | null): string {
  if (!hours) {
    return "";
  }
  return Object.entries(hours)
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n");
}

function textToHours(text: string): Record<string, string> | null {
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }

  const result: Record<string, string> = {};
  for (const line of trimmed.split("\n")) {
    const cleaned = line.trim();
    if (!cleaned) {
      continue;
    }
    const idx = cleaned.indexOf(":");
    if (idx <= 0) {
      throw new Error("invalid_opening_hours");
    }
    const key = cleaned.slice(0, idx).trim();
    const value = cleaned.slice(idx + 1).trim();
    if (!key || !value) {
      throw new Error("invalid_opening_hours");
    }
    result[key] = value;
  }

  return result;
}

export function MallBoard() {
  const [tokenInput, setTokenInput] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [authNeeded, setAuthNeeded] = useState(true);

  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [hoursText, setHoursText] = useState("");
  const [description, setDescription] = useState("");
  const [isEnabled, setIsEnabled] = useState(true);
  const [sameFloorMinutes, setSameFloorMinutes] = useState("3");
  const [perFloorMinutes, setPerFloorMinutes] = useState("2");
  const [mallId, setMallId] = useState<string | null>(null);

  const [merchants, setMerchants] = useState<Merchant[]>([]);
  const [newGenericName, setNewGenericName] = useState("");
  const [newGenericDesc, setNewGenericDesc] = useState("");
  const [newGenericUrl, setNewGenericUrl] = useState("https://example.com/");
  const [newGenericTags, setNewGenericTags] = useState("服装");
  const [creatingGeneric, setCreatingGeneric] = useState(false);

  // C28d：批量导入
  const [importText, setImportText] = useState("");
  const [importRows, setImportRows] = useState<ImportPreviewRow[] | null>(null);
  const [importSummary, setImportSummary] = useState<ImportSummary | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importUpsert, setImportUpsert] = useState(false);
  const [importFloorsOnly, setImportFloorsOnly] = useState(false);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<
    Record<
      string,
      {
        mall_id: string;
        floor: string;
        unit_number: string;
        tags: string;
        discoverable_in_mall: boolean;
        mobile_url: string;
        verified_link: boolean;
      }
    >
  >({});

  const merchantIds = useMemo(() => merchants.map((m) => m.agent_id), [merchants]);
  // 列表里几十个头像共用一个请求，每 5 秒问一次
  const avatarStates = useAgentStatuses(merchantIds);

  // Logo 上传 / 删除失败的提示：显示在该店「上传 Logo」按钮旁边（不是页面最底下）
  const [logoErrors, setLogoErrors] = useState<Record<string, string>>({});
  function setLogoError(agentId: string, message: string | null) {
    setLogoErrors((prev) => {
      const next = { ...prev };
      if (message === null) delete next[agentId];
      else next[agentId] = message;
      return next;
    });
  }

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [pendingShops, setPendingShops] = useState<Array<{ agent_id: string; name: string; status_label: string }>>([]);
  const [rejectReason, setRejectReason] = useState<Record<string, string>>({});

  useEffect(() => {
    const stored = readStoredToken();
    if (stored) {
      setToken(stored);
      setAuthNeeded(false);
    }
  }, []);

  const applyMall = useCallback((mall: Mall) => {
    setMallId(mall.id);
    setName(mall.name);
    setAddress(mall.address);
    setHoursText(hoursToText(mall.opening_hours));
    setDescription(mall.description);
    setIsEnabled(mall.is_enabled);
    setSameFloorMinutes(String(mall.walking_config.same_floor_minutes));
    setPerFloorMinutes(String(mall.walking_config.per_floor_minutes));
  }, []);

  const applyMerchants = useCallback((rows: Merchant[]) => {
    setMerchants(rows);
    const next: typeof drafts = {};
    for (const row of rows) {
      next[row.agent_id] = {
        mall_id: row.mall_id ?? "",
        floor: row.floor === null || row.floor === undefined ? "" : String(row.floor),
        unit_number: row.unit_number ?? "",
        tags: (row.tags ?? []).join(", "),
        discoverable_in_mall: row.discoverable_in_mall,
        mobile_url: row.mobile_entries?.find((entry) => entry.url)?.url ?? row.external_url ?? "",
        verified_link: row.mobile_entries?.some((entry) => entry.verified === true) === true,
      };
    }
    setDrafts(next);
  }, []);

  const load = useCallback(
    async (currentToken: string) => {
      try {
        const [mallRes, merchantsRes] = await Promise.all([
          fetch("/api/admin/mall", {
            headers: { Authorization: `Bearer ${currentToken}` },
          }),
          fetch("/api/admin/mall/merchants", {
            headers: { Authorization: `Bearer ${currentToken}` },
          }),
        ]);

        if (mallRes.status === 429 || merchantsRes.status === 429) {
          setErrorMessage("尝试太多次，请稍后再试。");
          return;
        }
        if (mallRes.status === 401 || merchantsRes.status === 401) {
          clearStoredToken();
          setToken(null);
          setAuthNeeded(true);
          setErrorMessage("口令错误或已失效，请重新输入");
          return;
        }

        if (!mallRes.ok || !merchantsRes.ok) {
          setErrorMessage("加载商场失败");
          return;
        }

        const mallBody = (await mallRes.json()) as { mall: Mall };
        const merchantsBody = (await merchantsRes.json()) as { merchants: Merchant[] };
        applyMall(mallBody.mall);
        applyMerchants(merchantsBody.merchants);
        const pendingRes = await fetch("/api/admin/mall/reviews/pending", {
          headers: { Authorization: `Bearer ${currentToken}` },
        });
        if (pendingRes.ok) {
          const pendingBody = (await pendingRes.json()) as {
            shops: Array<{ agent_id: string; name: string; status_label: string }>;
          };
          setPendingShops(Array.isArray(pendingBody.shops) ? pendingBody.shops : []);
        }
        setErrorMessage(null);
      } catch {
        setErrorMessage("网络异常");
      }
    },
    [applyMall, applyMerchants],
  );

  useEffect(() => {
    if (!token) {
      return;
    }
    void load(token);
  }, [token, load]);

  function handleSaveToken(event: FormEvent) {
    event.preventDefault();
    const next = tokenInput.trim();
    if (!next) {
      setErrorMessage("请输入管理员口令");
      return;
    }
    writeStoredToken(next);
    setTokenInput("");
    setErrorMessage(null);
    setAuthNeeded(false);
    setToken(next);
  }

  async function handleSaveMall(event: FormEvent) {
    event.preventDefault();
    if (!token) {
      return;
    }

    let openingHours: Record<string, string> | null;
    try {
      openingHours = textToHours(hoursText);
    } catch {
      setErrorMessage("营业时间格式不对，请用「键: 值」每行一条");
      return;
    }

    const same = Number(sameFloorMinutes);
    const per = Number(perFloorMinutes);
    if (!Number.isFinite(same) || same < 0 || !Number.isFinite(per) || per < 0) {
      setErrorMessage("步行时间须为非负数字");
      return;
    }

    try {
      const response = await fetch("/api/admin/mall", {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: name.trim(),
          address: address.trim(),
          opening_hours: openingHours,
          description: description.trim(),
          is_enabled: isEnabled,
          walking_config: {
            same_floor_minutes: same,
            per_floor_minutes: per,
          },
        }),
      });

      if (response.status === 401) {
        clearStoredToken();
        setToken(null);
        setAuthNeeded(true);
        setErrorMessage("口令错误或已失效，请重新输入");
        return;
      }

      if (response.status === 400) {
        setErrorMessage("保存失败：字段格式有误");
        return;
      }

      if (!response.ok) {
        setErrorMessage("保存商场失败");
        return;
      }

      const body = (await response.json()) as { mall: Mall };
      applyMall(body.mall);
      setErrorMessage(null);
      setSavedMessage("商场信息已保存");
      window.setTimeout(() => setSavedMessage(null), 2000);
    } catch {
      setErrorMessage("保存失败");
    }
  }

  function replaceMerchant(next: Merchant) {
    setMerchants((prev) => prev.map((row) => (row.agent_id === next.agent_id ? next : row)));
  }

  /** C26a：品类 / 图标改了就直接存（和「保存商家」分开） */
  async function handleAvatarField(
    agentId: string,
    patch: { category?: string; avatar_icon?: string | null },
  ) {
    if (!token) {
      return;
    }
    try {
      const response = await fetch(`/api/admin/mall/merchants/${agentId}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (response.status === 401) {
        clearStoredToken();
        setToken(null);
        setAuthNeeded(true);
        setErrorMessage("口令错误或已失效，请重新输入");
        return;
      }
      if (!response.ok) {
        setErrorMessage("保存头像设置失败");
        return;
      }
      const body = (await response.json()) as { merchant: Merchant };
      replaceMerchant(body.merchant);
      setErrorMessage(null);
    } catch {
      setErrorMessage("保存头像设置失败");
    }
  }

  async function handleLogoUpload(agentId: string, file: File | undefined) {
    if (!token || !file) {
      return;
    }
    // 先在浏览器里挡一道：类型、文件头、大小；通过后才发给服务器
    let dataUrl: string;
    try {
      ({ dataUrl } = await compressLogo(file));
    } catch (error) {
      setLogoError(agentId, error instanceof Error ? error.message : "图片处理失败");
      return;
    }
    try {
      const response = await fetch(`/api/admin/mall/merchants/${agentId}/avatar`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ avatar_url: dataUrl }),
      });
      if (response.status === 401) {
        clearStoredToken();
        setToken(null);
        setAuthNeeded(true);
        setErrorMessage("口令错误或已失效，请重新输入");
        return;
      }
      if (response.status === 400) {
        setLogoError(agentId, "Logo 不符合要求（只收 PNG / JPG / WebP，不能太大）");
        return;
      }
      if (!response.ok) {
        setLogoError(agentId, "上传 Logo 失败");
        return;
      }
      const body = (await response.json()) as { merchant: Merchant };
      replaceMerchant(body.merchant);
      setLogoError(agentId, null);
      setSavedMessage(`${body.merchant.shop_name} 的 Logo 已更新`);
      window.setTimeout(() => setSavedMessage(null), 2000);
    } catch {
      setLogoError(agentId, "上传 Logo 失败");
    }
  }

  async function handleLogoDelete(agentId: string) {
    if (!token) {
      return;
    }
    try {
      const response = await fetch(`/api/admin/mall/merchants/${agentId}/avatar`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        setLogoError(agentId, "删除 Logo 失败");
        return;
      }
      const body = (await response.json()) as { merchant: Merchant };
      replaceMerchant(body.merchant);
      setLogoError(agentId, null);
    } catch {
      setLogoError(agentId, "删除 Logo 失败");
    }
  }

  async function handleSaveMerchant(agentId: string) {
    if (!token) {
      return;
    }
    const draft = drafts[agentId];
    if (!draft) {
      return;
    }

    const floorTrimmed = draft.floor.trim();
    let floor: number | null = null;
    if (floorTrimmed !== "") {
      const parsed = Number(floorTrimmed);
      if (!Number.isInteger(parsed)) {
        setErrorMessage("楼层须为整数或空");
        return;
      }
      floor = parsed;
    }

    const tags = draft.tags
      .split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean);

    const merchantRow = merchants.find((row) => row.agent_id === agentId);
    try {
      if (merchantRow?.business_type === "generic") {
        const url = draft.mobile_url.trim();
        const onboard = await fetch(`/api/admin/mall/shop-onboard/${agentId}`, {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            miniapp_url: url || null,
            mobile_entries: url
              ? [
                  {
                    platform: "app",
                    label: "店铺外链",
                    search_hint: merchantRow.shop_name,
                    url,
                    verified: draft.verified_link,
                  },
                ]
              : [],
          }),
        });
        if (onboard.status === 401) {
          clearStoredToken();
          setToken(null);
          setAuthNeeded(true);
          setErrorMessage("口令错误或已失效，请重新输入");
          return;
        }
        if (onboard.status === 400) {
          setErrorMessage("手机入口未过白名单。无核实 URL 不编链接。");
          return;
        }
        if (!onboard.ok) {
          setErrorMessage("保存手机入口失败");
          return;
        }
      }
      const response = await fetch(`/api/admin/mall/merchants/${agentId}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          mall_id: draft.mall_id.trim() === "" ? null : draft.mall_id.trim(),
          floor,
          unit_number: draft.unit_number.trim() === "" ? null : draft.unit_number.trim(),
          tags,
          discoverable_in_mall: draft.discoverable_in_mall,
        }),
      });

      if (response.status === 401) {
        clearStoredToken();
        setToken(null);
        setAuthNeeded(true);
        setErrorMessage("口令错误或已失效，请重新输入");
        return;
      }

      if (response.status === 400) {
        setErrorMessage("保存商家失败：字段格式有误");
        return;
      }

      if (!response.ok) {
        setErrorMessage("保存商家失败");
        return;
      }

      const body = (await response.json()) as { merchant: Merchant };
      setMerchants((prev) =>
        prev.map((row) => (row.agent_id === agentId ? body.merchant : row)),
      );
      setDrafts((prev) => ({
        ...prev,
        [agentId]: {
          mall_id: body.merchant.mall_id ?? "",
          floor:
            body.merchant.floor === null || body.merchant.floor === undefined
              ? ""
              : String(body.merchant.floor),
          unit_number: body.merchant.unit_number ?? "",
          tags: (body.merchant.tags ?? []).join(", "),
          discoverable_in_mall: body.merchant.discoverable_in_mall,
          mobile_url: body.merchant.mobile_entries?.find((entry) => entry.url)?.url ?? body.merchant.external_url ?? "",
          verified_link: body.merchant.mobile_entries?.some((entry) => entry.verified === true) === true,
        },
      }));
      setErrorMessage(null);
      setSavedMessage(`${body.merchant.shop_name} 已保存`);
      window.setTimeout(() => setSavedMessage(null), 2000);
    } catch {
      setErrorMessage("保存商家失败");
    }
  }

  /** C28d：预览 / 确认共用；预览不写库，确认只写「将新增」的行 */
  async function runImport(mode: "preview" | "confirm") {
    if (!token) {
      return;
    }
    if (!importText.trim()) {
      setErrorMessage("请先粘贴要导入的表格");
      return;
    }
    setImportBusy(true);
    setErrorMessage(null);
    setImportMessage(null);
    try {
      const response = await fetch(`/api/admin/mall/generic-merchants/import/${mode}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          text: importText,
          mode: importFloorsOnly ? "floors" : importUpsert ? "upsert" : "insert",
          ...(mallId ? { mall_id: mallId } : {}),
        }),
      });
      if (response.status === 401) {
        clearStoredToken();
        setToken(null);
        setAuthNeeded(true);
        setErrorMessage("口令错误或已失效，请重新输入");
        return;
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        setErrorMessage(
          body.error === "too_many_rows"
            ? `一次最多导入 ${IMPORT_MAX_ROWS} 行，请分批`
            : body.error === "no_rows"
              ? "没有读到任何行"
              : "导入失败",
        );
        return;
      }
      const body = (await response.json()) as { summary: ImportSummary; rows: ImportPreviewRow[] };
      setImportRows(body.rows);
      setImportSummary(body.summary);
      if (mode === "confirm") {
        setImportMessage(
          `已写入 ${body.summary.created ?? 0} 家；更新 ${body.summary.updated ?? 0} 家；跳过已存在 ${body.summary.exists} 行；有错 ${body.summary.error} 行未写入`,
        );
        // 刷新入驻商家列表，让新店出现
        await load(token);
      }
    } catch {
      setErrorMessage("网络异常");
    } finally {
      setImportBusy(false);
    }
  }

  async function exportGenericCsv() {
    if (!token) {
      return;
    }
    try {
      const response = await fetch(
        `/api/admin/mall/generic-merchants/export.csv${mallId ? `?mall_id=${mallId}` : ""}`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      if (!response.ok) {
        setErrorMessage("导出失败");
        return;
      }
      const text = await response.text();
      const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
      const href = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = href;
      link.download = "generic-merchants.csv";
      link.click();
      URL.revokeObjectURL(href);
    } catch {
      setErrorMessage("导出失败");
    }
  }

  async function createGenericMerchant() {
    if (!token || !newGenericName.trim()) {
      setErrorMessage("请填写店名");
      return;
    }
    setCreatingGeneric(true);
    setErrorMessage(null);
    try {
      const response = await fetch("/api/admin/mall/generic-merchants", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: newGenericName.trim(),
          description: newGenericDesc.trim(),
          external_url: newGenericUrl.trim() || null,
          tags: newGenericTags
            .split(/[,，\s]+/)
            .map((x) => x.trim())
            .filter(Boolean),
          mall_id: mallId,
          category: "其他",
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        setErrorMessage(
          body.error === "invalid_external_url" ? "外链只允许 http/https" : "新建失败",
        );
        return;
      }
      const body = (await response.json()) as { merchant: Merchant };
      setMerchants((prev) => [...prev, body.merchant]);
      setDrafts((prev) => ({
        ...prev,
        [body.merchant.agent_id]: {
          mall_id: body.merchant.mall_id ?? "",
          floor:
            body.merchant.floor === null || body.merchant.floor === undefined
              ? ""
              : String(body.merchant.floor),
          unit_number: body.merchant.unit_number ?? "",
          tags: (body.merchant.tags ?? []).join(", "),
          discoverable_in_mall: body.merchant.discoverable_in_mall,
          mobile_url: body.merchant.mobile_entries?.find((entry) => entry.url)?.url ?? body.merchant.external_url ?? "",
          verified_link: body.merchant.mobile_entries?.some((entry) => entry.verified === true) === true,
        },
      }));
      setNewGenericName("");
      setNewGenericDesc("");
      setNewGenericUrl("https://example.com/");
      setNewGenericTags("服装");
      setSavedMessage(`${body.merchant.shop_name} 已创建`);
      window.setTimeout(() => setSavedMessage(null), 2000);
    } catch {
      setErrorMessage("新建失败");
    } finally {
      setCreatingGeneric(false);
    }
  }

  if (authNeeded || !token) {
    return (
      <main className="mx-auto flex min-h-[50vh] max-w-lg flex-col justify-center gap-6 px-6 py-10">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">商场</h1>
          <p className="mt-2 text-sm text-zinc-400">输入商场运营口令后编辑商场与入驻商家。店主请走店主入口。</p>
        </div>
        <form onSubmit={handleSaveToken} className="flex flex-col gap-3">
          <label className="text-sm text-zinc-300" htmlFor="admin-token-mall">
            管理员口令
          </label>
          <input
            id="admin-token-mall"
            type="password"
            value={tokenInput}
            onChange={(event) => setTokenInput(event.target.value)}
            className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
          />
          <button type="submit" className="rounded bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900">
            保存并查看
          </button>
        </form>
        {errorMessage ? <p className="text-sm text-rose-400">{errorMessage}</p> : null}
      </main>
    );
  }

  return (
    <main className="mx-auto min-h-screen max-w-3xl px-6 py-8">
      <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">商场</h1>
      <p className="mt-1 text-sm text-zinc-400">修改商场信息、步行规则，以及餐厅/影院/通用店家入驻与可发现性</p>

      <section className="mt-6 space-y-3 rounded border border-amber-900 bg-zinc-950/40 p-4" data-testid="pending-reviews">
        <h2 className="text-lg font-medium text-zinc-50">待审店铺</h2>
        <p className="text-xs text-zinc-500">
          店主入口申请、运营在此审批。通过后才进商场发现；驳回须写原因。店主看不到别家草稿。
        </p>
        {pendingShops.length === 0 ? (
          <p className="text-sm text-zinc-500">暂无待审。</p>
        ) : (
          <ul className="space-y-3">
            {pendingShops.map((shop) => (
              <li key={shop.agent_id} className="rounded border border-zinc-800 p-3">
                <div className="font-medium text-zinc-100">{shop.name}</div>
                <p className="text-xs text-zinc-500">{shop.status_label}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="rounded bg-emerald-500 px-3 py-1 text-sm text-zinc-950"
                    onClick={() =>
                      void (async () => {
                        await fetch(`/api/admin/mall/generic-merchants/${shop.agent_id}/approve`, {
                          method: "POST",
                          headers: { authorization: `Bearer ${token}` },
                        });
                        if (token) await load(token);
                      })()
                    }
                  >
                    通过上架
                  </button>
                  <input
                    className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-sm text-zinc-50"
                    placeholder="驳回原因"
                    value={rejectReason[shop.agent_id] ?? ""}
                    onChange={(event) =>
                      setRejectReason((prev) => ({ ...prev, [shop.agent_id]: event.target.value }))
                    }
                  />
                  <button
                    type="button"
                    className="rounded border border-rose-700 px-3 py-1 text-sm text-rose-200"
                    onClick={() =>
                      void (async () => {
                        const reason = (rejectReason[shop.agent_id] ?? "").trim() || "资料不符";
                        await fetch(`/api/admin/mall/generic-merchants/${shop.agent_id}/reject`, {
                          method: "POST",
                          headers: {
                            authorization: `Bearer ${token}`,
                            "content-type": "application/json",
                          },
                          body: JSON.stringify({ reason }),
                        });
                        if (token) await load(token);
                      })()
                    }
                  >
                    驳回
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <form onSubmit={handleSaveMall} className="mt-6 space-y-4 border-b border-zinc-800 pb-8">
        <label className="flex flex-col gap-1 text-sm text-zinc-300">
          商场名称
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-zinc-300">
          地址
          <input
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-zinc-300">
          简介
          <textarea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            rows={3}
            className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-50"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-zinc-300">
          营业时间（每行一条，如 mon-sun: 10:00-22:00）
          <textarea
            value={hoursText}
            onChange={(event) => setHoursText(event.target.value)}
            rows={4}
            className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-sm text-zinc-50"
          />
        </label>
        <fieldset className="space-y-2 text-sm text-zinc-300">
          <legend>启用状态</legend>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="mall-enabled"
              checked={isEnabled}
              onChange={() => setIsEnabled(true)}
            />
            启用
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="mall-enabled"
              checked={!isEnabled}
              onChange={() => setIsEnabled(false)}
            />
            停用
          </label>
        </fieldset>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-sm text-zinc-300">
            同层步行（分钟）
            <input
              value={sameFloorMinutes}
              onChange={(event) => setSameFloorMinutes(event.target.value)}
              className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm text-zinc-300">
            每跨一层（分钟）
            <input
              value={perFloorMinutes}
              onChange={(event) => setPerFloorMinutes(event.target.value)}
              className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
            />
          </label>
        </div>
        <button type="submit" className="rounded bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900">
          保存商场
        </button>
      </form>

      <section className="mt-8">

      <ShopOnboardForm token={token} onChanged={() => void load(token)} />

      <section className="mt-8 space-y-3 rounded border border-zinc-800 bg-zinc-950/40 p-4">
        <h2 className="text-lg font-medium text-zinc-50">新建通用店家（薄模板）</h2>
        <p className="text-xs text-zinc-500">
          只有名片、能力声明和外链，没有菜单和收银。外链只能是微信、抖音、美团、淘宝官方的 https 链接。
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm text-zinc-300">
            店名
            <input
              className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
              value={newGenericName}
              onChange={(e) => setNewGenericName(e.target.value)}
              placeholder="示例服装"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm text-zinc-300">
            外链
            <input
              className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
              value={newGenericUrl}
              onChange={(e) => setNewGenericUrl(e.target.value)}
              placeholder="https://example.com/..."
            />
          </label>
          <label className="flex flex-col gap-1 text-sm text-zinc-300 sm:col-span-2">
            简介
            <input
              className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
              value={newGenericDesc}
              onChange={(e) => setNewGenericDesc(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm text-zinc-300">
            标签（逗号分隔）
            <input
              className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
              value={newGenericTags}
              onChange={(e) => setNewGenericTags(e.target.value)}
            />
          </label>
          <div className="flex items-end">
            <button
              type="button"
              disabled={creatingGeneric}
              onClick={() => void createGenericMerchant()}
              className="rounded bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900 disabled:opacity-50"
            >
              {creatingGeneric ? "创建中…" : "新建"}
            </button>
          </div>
        </div>
      </section>

      <section className="mt-8 space-y-3 rounded border border-zinc-800 bg-zinc-950/40 p-4" data-testid="import-section">
        <h2 className="text-lg font-medium text-zinc-50">批量导入薄店家</h2>
        <p className="text-xs text-zinc-500">
          从表格里复制粘贴（也可以粘 CSV）。列：店名、楼层、标签（用「、」分隔）、简介、外链（可空）、铺位。
          一次最多 {IMPORT_MAX_ROWS} 行；只导入当前启用商场（或所选 mall_id）下的通用店家。不会改已有的餐厅、影院（除非勾选覆盖本商场 generic）。默认同名跳过，也不会动别的商场。
          勾选「只改楼层」时：按店名更新本商场楼层/铺位，不新建、不改简介外链；楼层填「未核」或留空可回滚到未核标注。先「预览」再「确认写入」。
        </p>
        <textarea
          className="h-40 w-full rounded border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-50"
          value={importText}
          onChange={(e) => {
            setImportText(e.target.value);
            setImportRows(null);
            setImportSummary(null);
            setImportMessage(null);
          }}
          placeholder={"店名\t楼层\t铺位\nCOACH（旗舰店）\t2\t运营核验·B馆2F"}
          aria-label="批量导入内容"
        />
        <label className="flex items-center gap-2 text-sm text-zinc-300">
          <input
            type="checkbox"
            checked={importUpsert}
            disabled={importFloorsOnly} // pragma: allowlist secret
            onChange={(event) => setImportUpsert(event.target.checked)}
          />
          覆盖本商场已有店（按 mall 过滤，不改别家商场）
        </label>
        <label className="flex items-center gap-2 text-sm text-zinc-300">
          <input
            type="checkbox"
            data-testid="import-floors-only"
            checked={importFloorsOnly}
            onChange={(event) => {
              setImportFloorsOnly(event.target.checked);
              if (event.target.checked) setImportUpsert(false);
            }}
          />
          只改楼层/铺位（预览后可回滚到「未核」；不静默改简介）
        </label>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={importBusy}
            onClick={() => void runImport("preview")}
            className="rounded bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900 disabled:opacity-50"
          >
            预览
          </button>
          <button
            type="button"
            disabled={importBusy || !importSummary || ((importSummary.new ?? 0) + (importSummary.update ?? 0) === 0)} // pragma: allowlist secret
            onClick={() => void runImport("confirm")}
            className="rounded bg-emerald-500 px-4 py-2 text-sm font-medium text-zinc-950 disabled:opacity-40"
          >
            确认写入{importSummary ? `（新增 ${importSummary.new} / 更新 ${importSummary.update ?? 0}）` : ""}
          </button>
          <button
            type="button"
            onClick={() => void exportGenericCsv()}
            className="rounded border border-zinc-600 px-4 py-2 text-sm text-zinc-200"
          >
            导出当前通用店 CSV
          </button>
        </div>
        {importSummary ? (
          <p className="text-sm text-zinc-300" data-testid="import-summary">
            共 {importSummary.total} 行：将新增 {importSummary.new}，将更新 {importSummary.update ?? 0}，已存在 {importSummary.exists}，有错 {importSummary.error}
          </p>
        ) : null}
        {importMessage ? <p className="text-sm text-emerald-400">{importMessage}</p> : null}
        {importRows ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-zinc-300">
              <thead className="text-zinc-500">
                <tr>
                  <th className="px-2 py-1">行</th>
                  <th className="px-2 py-1">店名</th>
                  <th className="px-2 py-1">状态</th>
                  <th className="px-2 py-1">说明</th>
                </tr>
              </thead>
              <tbody>
                {importRows.map((r) => (
                  <tr
                    key={r.row}
                    className={r.status === "error" ? "bg-rose-950/40" : r.status === "exists" ? "bg-zinc-900" : ""}
                    data-status={r.status}
                  >
                    <td className="px-2 py-1">{r.row}</td>
                    <td className="px-2 py-1">{r.data?.name ?? (r.input_name ? r.input_name : "（空）")}</td>
                    <td className="px-2 py-1">{IMPORT_STATUS_LABEL[r.status]}</td>
                    <td className="px-2 py-1 text-rose-300">{r.error_messages.join("；")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>

        <h2 className="text-lg font-medium text-zinc-50">入驻商家</h2>
        <p className="mt-1 text-sm text-zinc-400">
          餐厅与影院的店铺助手。「所在商场」选「未入驻」表示不在商场里
          {mallId && name ? `（当前商场：${name}）` : ""}
        </p>

        <ul className="mt-4 space-y-6">
          {merchants.map((merchant) => {
            const draft = drafts[merchant.agent_id];
            if (!draft) {
              return null;
            }
            return (
              <li
                key={merchant.agent_id}
                className="space-y-3 border-b border-zinc-800 pb-6 last:border-b-0"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <AgentAvatar
                    category={merchant.category}
                    avatarIcon={merchant.avatar_icon}
                    avatarUrl={merchant.avatar_url}
                    state={avatarStates[merchant.agent_id] ?? "idle"}
                    size={36}
                    label={`${merchant.shop_name}${merchant.business_type === "generic" ? "（通用）" : ""}`}
                  />
                  <span className="font-medium text-zinc-50">{merchant.shop_name}</span>
                  <span className="text-xs text-zinc-500">
                    {merchant.business_type === "cinema" ? "影院" : merchant.business_type === "generic" ? "通用" : "餐厅"}
                  </span>
                  {merchant.business_type === "generic" && merchant.external_url ? (
                    <a
                      href={merchant.external_url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs text-sky-400 underline"
                    >
                      外链
                    </a>
                  ) : null}
                  {avatarStates[merchant.agent_id] === "offline" ? (
                    <span className="text-xs text-amber-400">
                      当前离线：店铺休息中，或现在不在营业时间内（头像灰色）
                    </span>
                  ) : null}
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="flex flex-col gap-1 text-sm text-zinc-300">
                    所在商场
                    <select
                      aria-label={`所在商场 ${merchant.shop_name}`}
                      value={draft.mall_id}
                      onChange={(event) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [merchant.agent_id]: { ...draft, mall_id: event.target.value },
                        }))
                      }
                      className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
                    >
                      <option value="">未入驻</option>
                      {mallId ? <option value={mallId}>{name || "本商场"}</option> : null}
                      {draft.mall_id && draft.mall_id !== mallId ? (
                        <option value={draft.mall_id}>其他商场</option>
                      ) : null}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-sm text-zinc-300">
                    楼层
                    <input
                      aria-label={`楼层 ${merchant.shop_name}`}
                      value={draft.floor}
                      onChange={(event) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [merchant.agent_id]: { ...draft, floor: event.target.value },
                        }))
                      }
                      placeholder="整数；未核请留空"
                      className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-sm text-zinc-300">
                    铺位号 / 楼层备注
                    <input
                      aria-label={`铺位号 ${merchant.shop_name}`}
                      value={draft.unit_number}
                      onChange={(event) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [merchant.agent_id]: { ...draft, unit_number: event.target.value },
                        }))
                      }
                      placeholder="未核 · 来源：Phase23 清单"
                      className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-sm text-zinc-300">
                    标签（逗号分隔）
                    <input
                      value={draft.tags}
                      onChange={(event) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [merchant.agent_id]: { ...draft, tags: event.target.value },
                        }))
                      }
                      className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
                    />
                  </label>
                </div>
                <div className="flex flex-wrap items-end gap-3 text-sm text-zinc-300">
                  <label className="flex flex-col gap-1">
                    品类
                    <select
                      aria-label={`品类 ${merchant.shop_name}`}
                      value={merchant.category}
                      onChange={(event) =>
                        void handleAvatarField(merchant.agent_id, { category: event.target.value })
                      }
                      className="rounded border border-zinc-700 bg-zinc-900 px-2 py-2 text-zinc-50"
                    >
                      {AVATAR_OPTIONS.map((option) => (
                        <option key={option} value={option}>
                          {option}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    图标
                    <select
                      aria-label={`图标 ${merchant.shop_name}`}
                      value={merchant.avatar_icon ?? ""}
                      onChange={(event) =>
                        void handleAvatarField(merchant.agent_id, {
                          avatar_icon: event.target.value === "" ? null : event.target.value,
                        })
                      }
                      className="rounded border border-zinc-700 bg-zinc-900 px-2 py-2 text-zinc-50"
                    >
                      <option value="">跟随品类</option>
                      {AVATAR_OPTIONS.map((option) => (
                        <option key={option} value={option}>
                          {option}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="cursor-pointer rounded border border-zinc-700 px-3 py-2">
                    上传 Logo
                    <input
                      type="file"
                      accept={LOGO_ACCEPT}
                      aria-label={`上传 Logo ${merchant.shop_name}`}
                      className="sr-only"
                      onChange={(event) => {
                        const input = event.target;
                        void handleLogoUpload(merchant.agent_id, input.files?.[0]);
                        input.value = "";
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={!merchant.avatar_url}
                    onClick={() => void handleLogoDelete(merchant.agent_id)}
                    className="rounded border border-zinc-700 px-3 py-2 disabled:opacity-40"
                  >
                    删除 Logo
                  </button>
                  {logoErrors[merchant.agent_id] ? (
                    <p role="alert" className="basis-full text-sm text-rose-400">
                      {logoErrors[merchant.agent_id]}
                    </p>
                  ) : null}
                </div>
                <label className="flex items-center gap-2 text-sm text-zinc-300">
                  <input
                    type="checkbox"
                    checked={draft.discoverable_in_mall}
                    onChange={(event) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [merchant.agent_id]: {
                          ...draft,
                          discoverable_in_mall: event.target.checked,
                        },
                      }))
                    }
                  />
                  商场内可发现
                </label>
                {merchant.business_type === "generic" ? (
                  <div className="space-y-2 rounded border border-zinc-800 p-3">
                    <p className="text-xs text-amber-200">无核实 URL 不编链接。只贴不勾「已核验」则顾客不可点。</p>
                    <label className="flex flex-col gap-1 text-sm text-zinc-300">
                      已核验手机入口（https）
                      <input
                        aria-label={`手机入口 ${merchant.shop_name}`}
                        value={draft.mobile_url ?? ""}
                        onChange={(event) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [merchant.agent_id]: { ...draft, mobile_url: event.target.value },
                          }))
                        }
                        placeholder="https://…"
                        className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
                      />
                    </label>
                    <label className="flex items-center gap-2 text-sm text-zinc-300">
                      <input
                        type="checkbox"
                        aria-label={`外链已核验 ${merchant.shop_name}`}
                        checked={draft.verified_link}
                        onChange={(event) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [merchant.agent_id]: { ...draft, verified_link: event.target.checked },
                          }))
                        }
                      />
                      已核验（白名单 https 才可点）
                    </label>
                  </div>
                ) : null}
                <button
                  type="button"
                  onClick={() => void handleSaveMerchant(merchant.agent_id)}
                  className="rounded bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900"
                >
                  保存商家
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      {errorMessage ? <p className="mt-4 text-sm text-rose-400">{errorMessage}</p> : null}
      {savedMessage ? <p className="mt-4 text-sm text-emerald-400">{savedMessage}</p> : null}
    </main>
  );
}
