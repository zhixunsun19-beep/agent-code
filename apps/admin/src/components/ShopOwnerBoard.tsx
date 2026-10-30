"use client";

import { useState, type FormEvent } from "react";

import { ShopOnboardForm, type OnboardShop } from "./ShopOnboardForm";

const SHOP_TOKEN_KEY = "agent-code:shop-token";

export function ShopOwnerBoard() {
  const [tokenInput, setTokenInput] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [shop, setShop] = useState<OnboardShop | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleLogin(event: FormEvent) {
    event.preventDefault();
    const next = tokenInput.trim();
    if (!next) return;
    setError(null);
    const res = await fetch("/api/admin/mall/shop/me", {
      headers: { authorization: `Bearer ${next}` },
    });
    if (res.status === 429) {
      setError("尝试太多次，请稍后再试。");
      return;
    }
    if (res.status === 401 || res.status === 403) {
      setError("店主口令不对，或这不是店主入口。");
      return;
    }
    if (!res.ok) {
      setError("读不到店铺，请找商场运营重置口令。");
      return;
    }
    const body = (await res.json()) as { shop: OnboardShop };
    setShop(body.shop);
    setToken(next);
    try {
      sessionStorage.setItem(SHOP_TOKEN_KEY, next);
    } catch {
      // ignore
    }
  }

  function logout() {
    setToken(null);
    setShop(null);
    try {
      sessionStorage.removeItem(SHOP_TOKEN_KEY);
    } catch {
      // ignore
    }
  }

  if (!token || !shop) {
    return (
      <main className="mx-auto flex min-h-[50vh] max-w-lg flex-col justify-center gap-6 px-6 py-10">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">店主入口</h1>
          <p className="mt-2 text-sm text-zinc-400">输入本店口令，只能改自家资料，不能上架。</p>
        </div>
        <form onSubmit={(e) => void handleLogin(e)} className="flex flex-col gap-3">
          <label className="text-sm text-zinc-300" htmlFor="shop-token">
            店主口令
          </label>
          <input
            id="shop-token"
            type="password"
            value={tokenInput}
            onChange={(event) => setTokenInput(event.target.value)}
            className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
          />
          <button type="submit" className="rounded bg-emerald-500 px-4 py-2 text-sm font-medium text-zinc-950">
            进入本店
          </button>
        </form>
        {error ? <p className="text-sm text-rose-400">{error}</p> : null}
      </main>
    );
  }

  return (
    <main className="mx-auto min-h-screen max-w-3xl px-6 py-8">
      <div className="mb-4 flex items-center justify-between">
        <p className="text-sm text-zinc-400">店主 · {shop.name}</p>
        <button type="button" onClick={logout} className="text-xs text-zinc-400 underline">
          退出店主
        </button>
      </div>
      <ShopOnboardForm
        token={token}
        role="shop"
        initialShop={shop}
        onChanged={() => {
          void (async () => {
            const res = await fetch("/api/admin/mall/shop/me", {
              headers: { authorization: `Bearer ${token}` },
            });
            if (!res.ok) return;
            const body = (await res.json()) as { shop: OnboardShop };
            setShop(body.shop);
          })();
        }}
      />
    </main>
  );
}
