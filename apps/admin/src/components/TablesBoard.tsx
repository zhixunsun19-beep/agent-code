"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

import {
  clearStoredToken,
  readStoredToken,
  writeStoredToken,
} from "../lib/orders";

type TableRow = {
  table_id: string;
  label: string;
  agent_id: string;
  code_id: string;
  code_status: "active" | "disabled";
  customer_url: string;
};

async function downloadWithToken(url: string, token: string, filename: string) {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (response.status === 401) {
    throw new Error("unauthorized");
  }

  if (!response.ok) {
    throw new Error("download_failed");
  }

  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
}

export function TablesBoard() {
  const [tokenInput, setTokenInput] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [authNeeded, setAuthNeeded] = useState(true);
  const [rows, setRows] = useState<TableRow[]>([]);
  const [label, setLabel] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busyCodeId, setBusyCodeId] = useState<string | null>(null);

  useEffect(() => {
    const stored = readStoredToken();
    if (stored) {
      setToken(stored);
      setAuthNeeded(false);
    }
  }, []);

  const load = useCallback(async (currentToken: string) => {
    try {
      const response = await fetch("/api/admin/tables", {
        headers: { Authorization: `Bearer ${currentToken}` },
      });

      if (response.status === 401) {
        clearStoredToken();
        setToken(null);
        setAuthNeeded(true);
        setErrorMessage("口令错误或已失效，请重新输入");
        return;
      }

      if (!response.ok) {
        setErrorMessage("加载桌位失败");
        return;
      }

      const body = (await response.json()) as { tables?: TableRow[] };
      setRows(Array.isArray(body.tables) ? body.tables : []);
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
    setTokenInput("");
    setErrorMessage(null);
    setAuthNeeded(false);
    setToken(next);
  }

  async function handleCreate(event: FormEvent) {
    event.preventDefault();
    if (!token) {
      return;
    }

    const nextLabel = label.trim();
    if (!nextLabel) {
      setErrorMessage("请输入桌号");
      return;
    }

    try {
      const response = await fetch("/api/admin/tables", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ label: nextLabel }),
      });

      if (response.status === 401) {
        clearStoredToken();
        setToken(null);
        setAuthNeeded(true);
        setErrorMessage("口令错误或已失效，请重新输入");
        return;
      }

      if (response.status === 409) {
        setErrorMessage("桌号已存在");
        return;
      }

      if (!response.ok) {
        setErrorMessage("新增桌位失败");
        return;
      }

      setLabel("");
      setErrorMessage(null);
      await load(token);
    } catch {
      setErrorMessage("新增桌位失败");
    }
  }

  async function toggleStatus(row: TableRow) {
    if (!token) {
      return;
    }

    const next = row.code_status === "active" ? "disabled" : "active";
    setBusyCodeId(row.code_id);

    try {
      const response = await fetch(`/api/admin/codes/${row.code_id}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ status: next }),
      });

      if (response.status === 401) {
        clearStoredToken();
        setToken(null);
        setAuthNeeded(true);
        setErrorMessage("口令错误或已失效，请重新输入");
        return;
      }

      if (!response.ok) {
        setErrorMessage("切换状态失败");
        return;
      }

      await load(token);
    } catch {
      setErrorMessage("切换状态失败");
    } finally {
      setBusyCodeId(null);
    }
  }

  async function downloadOne(row: TableRow) {
    if (!token) {
      return;
    }

    try {
      await downloadWithToken(
        `/api/admin/codes/${row.code_id}/qr.png`,
        token,
        `${row.label}_${row.code_id}.png`,
      );
    } catch (error) {
      if (error instanceof Error && error.message === "unauthorized") {
        clearStoredToken();
        setToken(null);
        setAuthNeeded(true);
        setErrorMessage("口令错误或已失效，请重新输入");
        return;
      }
      setErrorMessage("下载失败");
    }
  }

  async function downloadBatch() {
    if (!token) {
      return;
    }

    try {
      await downloadWithToken("/api/admin/qr/batch.zip", token, "agent-code-qr.zip");
    } catch (error) {
      if (error instanceof Error && error.message === "unauthorized") {
        clearStoredToken();
        setToken(null);
        setAuthNeeded(true);
        setErrorMessage("口令错误或已失效，请重新输入");
        return;
      }
      setErrorMessage("批量下载失败");
    }
  }

  if (authNeeded || !token) {
    return (
      <main className="mx-auto flex min-h-[50vh] max-w-lg flex-col justify-center gap-6 px-6 py-10">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">桌位与二维码</h1>
          <p className="mt-2 text-sm text-zinc-400">输入管理员口令后管理桌位与二维码。</p>
        </div>
        <form onSubmit={handleSave} className="flex flex-col gap-3">
          <label className="text-sm text-zinc-300" htmlFor="admin-token-tables">
            管理员口令
          </label>
          <input
            id="admin-token-tables"
            type="password"
            value={tokenInput}
            onChange={(event) => setTokenInput(event.target.value)}
            className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
          />
          <button
            type="submit"
            className="rounded bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900"
          >
            保存并查看
          </button>
        </form>
        {errorMessage ? <p className="text-sm text-rose-400">{errorMessage}</p> : null}
      </main>
    );
  }

  return (
    <main className="mx-auto min-h-screen max-w-4xl px-6 py-8">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">桌位与二维码</h1>
          <p className="mt-1 text-sm text-zinc-400">新增桌位会自动创建助手与访问码</p>
        </div>
        <button
          type="button"
          onClick={() => {
            void downloadBatch();
          }}
          className="rounded border border-zinc-600 px-3 py-1.5 text-sm text-zinc-200 hover:bg-zinc-900"
        >
          批量下载 ZIP
        </button>
      </header>

      <form onSubmit={handleCreate} className="mb-6 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm text-zinc-300">
          桌号标签
          <input
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
            placeholder="例如 11"
          />
        </label>
        <button
          type="submit"
          className="rounded bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900"
        >
          新增桌位
        </button>
      </form>

      {errorMessage ? <p className="mb-4 text-sm text-rose-400">{errorMessage}</p> : null}

      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-sm text-zinc-200">
          <thead className="border-b border-zinc-800 text-zinc-400">
            <tr>
              <th className="py-2 pr-3">桌号</th>
              <th className="py-2 pr-3">码</th>
              <th className="py-2 pr-3">状态</th>
              <th className="py-2 pr-3">顾客地址</th>
              <th className="py-2">操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={`${row.table_id}-${row.code_id}`} className="border-b border-zinc-900">
                <td className="py-3 pr-3">{row.label}</td>
                <td className="py-3 pr-3 font-mono text-xs">{row.code_id}</td>
                <td className="py-3 pr-3">{row.code_status === "active" ? "启用" : "停用"}</td>
                <td className="py-3 pr-3 text-xs text-zinc-400">{row.customer_url}</td>
                <td className="py-3">
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busyCodeId === row.code_id}
                      onClick={() => {
                        void toggleStatus(row);
                      }}
                      className="rounded border border-zinc-700 px-2 py-1 text-xs hover:bg-zinc-900"
                    >
                      {row.code_status === "active" ? "停用" : "启用"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void downloadOne(row);
                      }}
                      className="rounded border border-zinc-700 px-2 py-1 text-xs hover:bg-zinc-900"
                    >
                      下载二维码
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}
