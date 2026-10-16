"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

import { clearStoredToken, readStoredToken, writeStoredToken } from "../lib/orders";

type ClientRow = {
  id: string;
  name: string;
  token_prefix: string;
  allowed_skills: string[];
  status: "active" | "disabled";
  last_used_at: string | null;
  created_at: string;
};

type CallRow = {
  id: string;
  created_at: string;
  client_name: string | null;
  client_prefix: string | null;
  skill: string;
  result: string;
  reject_reason: string | null;
  trace_id?: string | null;
};

type SkillsByType = {
  restaurant?: string[];
  cinema?: string[];
  mall?: string[];
  generic?: string[];
};

const SKILL_GROUP_LABELS: Array<{ key: keyof SkillsByType; label: string }> = [
  { key: "restaurant", label: "餐厅" },
  { key: "cinema", label: "影院" },
  { key: "mall", label: "商场" },
  { key: "generic", label: "通用店家" },
];

export function ExternalBoard() {
  const [tokenInput, setTokenInput] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [authNeeded, setAuthNeeded] = useState(true);
  const [clients, setClients] = useState<ClientRow[]>([]);
  const [calls, setCalls] = useState<CallRow[]>([]);
  const [availableSkills, setAvailableSkills] = useState<string[]>([]);
  const [skillsByType, setSkillsByType] = useState<SkillsByType | null>(null);
  const [name, setName] = useState("");
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [traceFilter, setTraceFilter] = useState("");

  useEffect(() => {
    const stored = readStoredToken();
    if (stored) {
      setToken(stored);
      setAuthNeeded(false);
    }
  }, [traceFilter]);

  const load = useCallback(async (currentToken: string) => {
    try {
      const callsUrl =
        traceFilter.trim().length > 0
          ? `/api/admin/external-calls?trace_id=${encodeURIComponent(traceFilter.trim())}`
          : "/api/admin/external-calls";
      const [clientsRes, callsRes] = await Promise.all([
        fetch("/api/admin/external-clients", {
          headers: { Authorization: `Bearer ${currentToken}` },
        }),
        fetch(callsUrl, {
          headers: { Authorization: `Bearer ${currentToken}` },
        }),
      ]);

      if (clientsRes.status === 401 || callsRes.status === 401) {
        clearStoredToken();
        setToken(null);
        setAuthNeeded(true);
        setErrorMessage("口令错误或已失效，请重新输入");
        return;
      }

      if (!clientsRes.ok || !callsRes.ok) {
        setErrorMessage("加载对外接口失败");
        return;
      }

      const clientsBody = (await clientsRes.json()) as {
        clients?: ClientRow[];
        available_skills?: string[];
        available_skills_by_type?: SkillsByType;
      };
      const callsBody = (await callsRes.json()) as { calls?: CallRow[] };

      const byType =
        clientsBody.available_skills_by_type &&
        typeof clientsBody.available_skills_by_type === "object"
          ? clientsBody.available_skills_by_type
          : null;
      setSkillsByType(byType);

      const skills = Array.isArray(clientsBody.available_skills)
        ? clientsBody.available_skills
        : byType
          ? [
              ...(Array.isArray(byType.restaurant) ? byType.restaurant : []),
              ...(Array.isArray(byType.cinema) ? byType.cinema : []),
            ]
          : [];
      setAvailableSkills(skills);
      setSelectedSkills((prev) => (prev.length === 0 ? [...skills] : prev));
      setClients(Array.isArray(clientsBody.clients) ? clientsBody.clients : []);
      setCalls(Array.isArray(callsBody.calls) ? callsBody.calls : []);
      setErrorMessage(null);
    } catch {
      setErrorMessage("网络异常");
    }
  }, []);

  useEffect(() => {
    if (!token) {
      return;
    }
    void load(token);
  }, [token, load]);

  function handleSave(event: FormEvent) {
    event.preventDefault();
    const next = tokenInput.trim();
    if (!next) {
      setErrorMessage("请输入管理员口令");
      return;
    }
    writeStoredToken(next);
    setToken(next);
    setAuthNeeded(false);
  }

  async function handleCreate(event: FormEvent) {
    event.preventDefault();
    if (!token) {
      return;
    }
    setCreatedToken(null);
    const response = await fetch("/api/admin/external-clients", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: name.trim(),
        allowedSkills: selectedSkills,
      }),
    });

    if (response.status === 401) {
      clearStoredToken();
      setToken(null);
      setAuthNeeded(true);
      return;
    }

    if (!response.ok) {
      setErrorMessage("创建凭证失败");
      return;
    }

    const body = (await response.json()) as { token?: string };
    setCreatedToken(body.token ?? null);
    setName("");
    await load(token);
  }

  async function setStatus(id: string, status: "active" | "disabled") {
    if (!token) {
      return;
    }
    const response = await fetch(`/api/admin/external-clients/${id}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ status }),
    });
    if (response.ok) {
      await load(token);
    }
  }

  if (authNeeded || !token) {
    return (
      <div className="mx-auto max-w-lg px-6 py-10">
        <h1 className="mb-4 text-xl font-semibold">对外接口</h1>
        <form onSubmit={handleSave} className="space-y-3">
          <input
            className="w-full rounded border border-zinc-700 bg-zinc-900 px-3 py-2"
            type="password"
            value={tokenInput}
            onChange={(event) => setTokenInput(event.target.value)}
            placeholder="管理员口令"
          />
          <button type="submit" className="rounded bg-zinc-100 px-3 py-1.5 text-zinc-900">
            进入
          </button>
        </form>
        {errorMessage ? <p className="mt-3 text-sm text-red-400">{errorMessage}</p> : null}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-8 px-6 py-8">
      <h1 className="text-xl font-semibold">对外接口</h1>
      {errorMessage ? <p className="text-sm text-red-400">{errorMessage}</p> : null}

      <section className="space-y-3">
        <h2 className="text-lg">新建凭证</h2>
        <form onSubmit={handleCreate} className="space-y-3">
          <input
            className="w-full max-w-md rounded border border-zinc-700 bg-zinc-900 px-3 py-2"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="名称，例如：测试助理"
            required
          />
          {skillsByType ? (
            <div className="space-y-3">
              {SKILL_GROUP_LABELS.map(({ key, label }) => {
                const groupSkills = Array.isArray(skillsByType[key]) ? skillsByType[key]! : [];
                if (groupSkills.length === 0) {
                  return null;
                }
                return (
                  <div key={key} className="space-y-2">
                    <p className="text-sm font-medium text-zinc-300">{label}</p>
                    <div className="flex flex-wrap gap-3 text-sm">
                      {groupSkills.map((skill) => {
                        const checked = selectedSkills.includes(skill);
                        return (
                          <label key={skill} className="flex items-center gap-1">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                setSelectedSkills((prev) =>
                                  checked
                                    ? prev.filter((item) => item !== skill)
                                    : [...prev, skill],
                                );
                              }}
                            />
                            {skill}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-wrap gap-3 text-sm">
              {availableSkills.map((skill) => {
                const checked = selectedSkills.includes(skill);
                return (
                  <label key={skill} className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {
                        setSelectedSkills((prev) =>
                          checked ? prev.filter((item) => item !== skill) : [...prev, skill],
                        );
                      }}
                    />
                    {skill}
                  </label>
                );
              })}
            </div>
          )}
          <button type="submit" className="rounded bg-zinc-100 px-3 py-1.5 text-zinc-900">
            创建
          </button>
        </form>
        {createdToken ? (
          <div className="rounded border border-amber-600/50 bg-amber-950/40 p-3 text-sm">
            <p className="font-medium text-amber-200">请立即复制，关闭后无法再看</p>
            <code className="mt-2 block break-all text-amber-100">{createdToken}</code>
          </div>
        ) : null}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg">凭证列表</h2>
        <table className="w-full text-left text-sm">
          <thead className="text-zinc-400">
            <tr>
              <th className="py-1">名称</th>
              <th>前缀</th>
              <th>能力</th>
              <th>状态</th>
              <th>最后调用</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {clients.map((client) => (
              <tr key={client.id} className="border-t border-zinc-800">
                <td className="py-2">{client.name}</td>
                <td>
                  <code>{client.token_prefix}</code>
                </td>
                <td className="max-w-xs truncate">{client.allowed_skills.join(", ")}</td>
                <td>{client.status === "active" ? "启用" : "停用"}</td>
                <td>{client.last_used_at ? new Date(client.last_used_at).toLocaleString() : "—"}</td>
                <td>
                  {client.status === "active" ? (
                    <button
                      type="button"
                      className="text-amber-300 underline"
                      onClick={() => void setStatus(client.id, "disabled")}
                    >
                      停用
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="text-emerald-300 underline"
                      onClick={() => void setStatus(client.id, "active")}
                    >
                      启用
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg">最近调用（50）</h2>
        <form
          className="flex flex-wrap items-center gap-2 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            if (token) void load(token);
          }}
        >
          <input
            className="min-w-[16rem] flex-1 rounded border border-zinc-700 bg-zinc-900 px-3 py-1.5"
            value={traceFilter}
            onChange={(event) => setTraceFilter(event.target.value)}
            placeholder="按追踪编号筛选"
          />
          <button type="submit" className="rounded bg-zinc-100 px-3 py-1.5 text-zinc-900">
            筛选
          </button>
        </form>
        <table className="w-full text-left text-sm">
          <thead className="text-zinc-400">
            <tr>
              <th className="py-1">时间</th>
              <th>追踪</th>
              <th>调用方</th>
              <th>能力</th>
              <th>结果</th>
              <th>原因</th>
            </tr>
          </thead>
          <tbody>
            {calls.map((call) => (
              <tr key={call.id} className="border-t border-zinc-800">
                <td className="py-2">{new Date(call.created_at).toLocaleString()}</td>
                <td className="max-w-[8rem] truncate font-mono text-xs">{call.trace_id ?? "—"}</td>
                <td>
                  {call.client_name ?? "—"}
                  {call.client_prefix ? ` (${call.client_prefix})` : ""}
                </td>
                <td>{call.skill}</td>
                <td>{call.result}</td>
                <td>{call.reject_reason ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
