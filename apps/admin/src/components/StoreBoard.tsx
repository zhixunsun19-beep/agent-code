"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

import { clearStoredToken, readStoredToken, writeStoredToken } from "../lib/orders";

type Restaurant = {
  id: string;
  name: string;
  address: string;
  opening_hours: Record<string, string> | null;
  is_open: boolean;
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

export function StoreBoard() {
  const [tokenInput, setTokenInput] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [authNeeded, setAuthNeeded] = useState(true);
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [hoursText, setHoursText] = useState("");
  const [isOpen, setIsOpen] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  useEffect(() => {
    const stored = readStoredToken();
    if (stored) {
      setToken(stored);
      setAuthNeeded(false);
    }
  }, []);

  const load = useCallback(async (currentToken: string) => {
    try {
      const response = await fetch("/api/admin/restaurant", {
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
        setErrorMessage("加载店铺失败");
        return;
      }

      const body = (await response.json()) as { restaurant: Restaurant };
      setName(body.restaurant.name);
      setAddress(body.restaurant.address);
      setHoursText(hoursToText(body.restaurant.opening_hours));
      setIsOpen(body.restaurant.is_open);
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

  async function handleSaveStore(event: FormEvent) {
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

    try {
      const response = await fetch("/api/admin/restaurant", {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: name.trim(),
          address: address.trim(),
          openingHours,
          isOpen,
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
        setErrorMessage("保存失败");
        return;
      }

      const body = (await response.json()) as { restaurant: Restaurant };
      setName(body.restaurant.name);
      setAddress(body.restaurant.address);
      setHoursText(hoursToText(body.restaurant.opening_hours));
      setIsOpen(body.restaurant.is_open);
      setErrorMessage(null);
      setSavedMessage("已保存");
      window.setTimeout(() => setSavedMessage(null), 2000);
    } catch {
      setErrorMessage("保存失败");
    }
  }

  if (authNeeded || !token) {
    return (
      <main className="mx-auto flex min-h-[50vh] max-w-lg flex-col justify-center gap-6 px-6 py-10">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">店铺</h1>
          <p className="mt-2 text-sm text-zinc-400">输入管理员口令后编辑店铺信息。</p>
        </div>
        <form onSubmit={handleSaveToken} className="flex flex-col gap-3">
          <label className="text-sm text-zinc-300" htmlFor="admin-token-store">
            管理员口令
          </label>
          <input
            id="admin-token-store"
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
    <main className="mx-auto min-h-screen max-w-xl px-6 py-8">
      <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">店铺</h1>
      <p className="mt-1 text-sm text-zinc-400">修改店名、地址、营业时间与营业开关</p>

      <form onSubmit={handleSaveStore} className="mt-6 space-y-4">
        <label className="flex flex-col gap-1 text-sm text-zinc-300">
          店名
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
          营业时间（每行一条，如 mon-sun: 11:00-22:00）
          <textarea
            value={hoursText}
            onChange={(event) => setHoursText(event.target.value)}
            rows={4}
            className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-sm text-zinc-50"
          />
        </label>
        <fieldset className="space-y-2 text-sm text-zinc-300">
          <legend>营业状态</legend>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="is-open"
              checked={isOpen}
              onChange={() => setIsOpen(true)}
            />
            营业中
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="is-open"
              checked={!isOpen}
              onChange={() => setIsOpen(false)}
            />
            休息中
          </label>
        </fieldset>
        <button type="submit" className="rounded bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900">
          保存
        </button>
      </form>

      {errorMessage ? <p className="mt-4 text-sm text-rose-400">{errorMessage}</p> : null}
      {savedMessage ? <p className="mt-4 text-sm text-emerald-400">{savedMessage}</p> : null}
    </main>
  );
}
