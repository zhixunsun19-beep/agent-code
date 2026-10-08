"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

import { clearStoredToken, readStoredToken, writeStoredToken } from "../lib/orders";

type Mall = {
  id: string;
  name: string;
  address: string;
  opening_hours: Record<string, string> | null;
  description: string;
  is_enabled: boolean;
  walking_config: {
    same_floor_minutes: number;
    per_floor_minutes: number;
  };
};

type Merchant = {
  agent_id: string;
  business_type: "restaurant" | "cinema";
  shop_name: string;
  mall_id: string | null;
  floor: number | null;
  unit_number: string | null;
  tags: string[];
  discoverable_in_mall: boolean;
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
  const [drafts, setDrafts] = useState<
    Record<
      string,
      {
        mall_id: string;
        floor: string;
        unit_number: string;
        tags: string;
        discoverable_in_mall: boolean;
      }
    >
  >({});

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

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

    try {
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
        },
      }));
      setErrorMessage(null);
      setSavedMessage(`${body.merchant.shop_name} 已保存`);
      window.setTimeout(() => setSavedMessage(null), 2000);
    } catch {
      setErrorMessage("保存商家失败");
    }
  }

  if (authNeeded || !token) {
    return (
      <main className="mx-auto flex min-h-[50vh] max-w-lg flex-col justify-center gap-6 px-6 py-10">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">商场</h1>
          <p className="mt-2 text-sm text-zinc-400">输入管理员口令后编辑商场与入驻商家。</p>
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
      <p className="mt-1 text-sm text-zinc-400">修改商场信息、步行规则，以及餐厅/影院入驻与可发现性</p>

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
        <h2 className="text-lg font-medium text-zinc-50">入驻商家</h2>
        <p className="mt-1 text-sm text-zinc-400">
          餐厅与影院门店 Agent。商场 id 留空表示未入驻
          {mallId ? `（当前商场 ${mallId.slice(0, 8)}…）` : ""}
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
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-medium text-zinc-50">{merchant.shop_name}</span>
                  <span className="text-xs text-zinc-500">
                    {merchant.business_type === "cinema" ? "影院" : "餐厅"} ·{" "}
                    {merchant.agent_id.slice(0, 8)}…
                  </span>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="flex flex-col gap-1 text-sm text-zinc-300">
                    商场 id（可空）
                    <input
                      value={draft.mall_id}
                      onChange={(event) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [merchant.agent_id]: { ...draft, mall_id: event.target.value },
                        }))
                      }
                      placeholder={mallId ?? ""}
                      className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-50"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-sm text-zinc-300">
                    楼层
                    <input
                      value={draft.floor}
                      onChange={(event) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [merchant.agent_id]: { ...draft, floor: event.target.value },
                        }))
                      }
                      className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-sm text-zinc-300">
                    铺位号
                    <input
                      value={draft.unit_number}
                      onChange={(event) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [merchant.agent_id]: { ...draft, unit_number: event.target.value },
                        }))
                      }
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
