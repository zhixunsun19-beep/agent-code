"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

import {
  ADMIN_TOKEN_KEY,
  clearStoredToken,
  formatYuan,
  readStoredToken,
  writeStoredToken,
} from "../lib/orders";

type AdminMenuItem = {
  id: string;
  category_id: string;
  category_name: string;
  name: string;
  description: string;
  price_cents: number;
  spicy_level: number;
  tags: string[];
  is_available: boolean;
  sort_order: number;
};

type AdminMenuCategory = {
  id: string;
  name: string;
  sort_order: number;
};

type EditState = {
  id: string;
  name: string;
  description: string;
  priceYuan: string;
  spicyLevel: string;
  isAvailable: boolean;
  sortOrder: string;
};

export function MenuBoard() {
  const [tokenInput, setTokenInput] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [authNeeded, setAuthNeeded] = useState(true);
  const [items, setItems] = useState<AdminMenuItem[]>([]);
  const [categories, setCategories] = useState<AdminMenuCategory[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [edit, setEdit] = useState<EditState | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPriceYuan, setNewPriceYuan] = useState("");
  const [newCategoryId, setNewCategoryId] = useState("");
  const tokenRef = useRef<string | null>(null);

  useEffect(() => {
    const stored = readStoredToken();
    if (stored) {
      tokenRef.current = stored;
      setToken(stored);
      setAuthNeeded(false);
    }
  }, []);

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  useEffect(() => {
    if (!token) {
      return;
    }

    let cancelled = false;

    async function loadMenu() {
      const currentToken = tokenRef.current;
      if (!currentToken || cancelled) {
        return;
      }

      try {
        const response = await fetch("/api/admin/menu", {
          headers: { Authorization: `Bearer ${currentToken}` },
        });

        if (cancelled) {
          return;
        }

        if (response.status === 401) {
          clearStoredToken();
          tokenRef.current = null;
          setToken(null);
          setAuthNeeded(true);
          setErrorMessage("口令错误或已失效，请重新输入");
          return;
        }

        if (!response.ok) {
          setErrorMessage("加载菜单失败");
          return;
        }

        const body = (await response.json()) as {
          items?: AdminMenuItem[];
          categories?: AdminMenuCategory[];
        };
        setItems(Array.isArray(body.items) ? body.items : []);
        const nextCategories = Array.isArray(body.categories) ? body.categories : [];
        setCategories(nextCategories);
        setNewCategoryId((prev) => prev || nextCategories[0]?.id || "");
        setErrorMessage(null);
      } catch {
        if (!cancelled) {
          setErrorMessage("网络异常");
        }
      }
    }

    void loadMenu();

    return () => {
      cancelled = true;
    };
  }, [token]);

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

  function handleClear() {
    clearStoredToken();
    tokenRef.current = null;
    setToken(null);
    setItems([]);
    setCategories([]);
    setAuthNeeded(true);
    setErrorMessage(null);
  }

  async function patchItem(id: string, body: Record<string, unknown>) {
    const currentToken = tokenRef.current;
    if (!currentToken) {
      return;
    }

    const response = await fetch(`/api/admin/menu/items/${id}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${currentToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });

    if (response.status === 401) {
      handleClear();
      setErrorMessage("口令错误或已失效，请重新输入");
      return null;
    }

    if (response.status === 400) {
      setErrorMessage("价格必须是非负整数分");
      return null;
    }

    if (!response.ok) {
      setErrorMessage("保存失败");
      return null;
    }

    const payload = (await response.json()) as { item: AdminMenuItem };
    setItems((prev) => prev.map((row) => (row.id === id ? payload.item : row)));
    setErrorMessage(null);
    return payload.item;
  }

  async function toggleAvailable(item: AdminMenuItem) {
    await patchItem(item.id, { isAvailable: !item.is_available });
  }

  async function saveEdit() {
    if (!edit) {
      return;
    }

    const yuan = Number(edit.priceYuan);
    if (!Number.isFinite(yuan) || yuan < 0) {
      setErrorMessage("价格无效");
      return;
    }

    const priceCents = Math.round(yuan * 100);
    const spicyLevel = Number(edit.spicyLevel);
    const sortOrder = Number(edit.sortOrder);

    const saved = await patchItem(edit.id, {
      name: edit.name,
      description: edit.description,
      priceCents,
      spicyLevel,
      isAvailable: edit.isAvailable,
      sortOrder,
    });

    if (saved) {
      setEdit(null);
    }
  }

  async function createItem(event: FormEvent) {
    event.preventDefault();
    const currentToken = tokenRef.current;
    if (!currentToken || !newCategoryId) {
      return;
    }

    const yuan = Number(newPriceYuan);
    if (!Number.isFinite(yuan) || yuan < 0) {
      setErrorMessage("价格无效");
      return;
    }

    setCreating(true);

    try {
      const response = await fetch("/api/admin/menu/items", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${currentToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          categoryId: newCategoryId,
          name: newName.trim(),
          priceCents: Math.round(yuan * 100),
        }),
      });

      if (response.status === 401) {
        handleClear();
        setErrorMessage("口令错误或已失效，请重新输入");
        return;
      }

      if (response.status === 400) {
        setErrorMessage("价格必须是非负整数分");
        return;
      }

      if (!response.ok) {
        setErrorMessage("新建失败");
        return;
      }

      const payload = (await response.json()) as { item: AdminMenuItem };
      setItems((prev) => [...prev, payload.item]);
      setNewName("");
      setNewPriceYuan("");
      setErrorMessage(null);
    } catch {
      setErrorMessage("新建失败");
    } finally {
      setCreating(false);
    }
  }

  if (authNeeded || !token) {
    return (
      <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center gap-6 px-6 py-10">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">Agent Code · 菜单</h1>
          <p className="mt-2 text-sm text-zinc-400">输入管理员口令后管理本店菜单。</p>
        </div>
        <form onSubmit={handleSave} className="flex flex-col gap-3">
          <label className="text-sm text-zinc-300" htmlFor="admin-token-menu">
            管理员口令
          </label>
          <input
            id="admin-token-menu"
            type="password"
            autoComplete="current-password"
            value={tokenInput}
            onChange={(event) => setTokenInput(event.target.value)}
            className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50 outline-none focus:border-zinc-400"
          />
          <button
            type="submit"
            className="rounded bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900 hover:bg-white"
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
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">Agent Code · 菜单</h1>
          <p className="mt-1 text-sm text-zinc-400">口令键：{ADMIN_TOKEN_KEY}</p>
        </div>
        <button
          type="button"
          onClick={handleClear}
          className="rounded border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 hover:border-zinc-500"
        >
          清除口令
        </button>
      </header>

      {errorMessage ? <p className="mb-4 text-sm text-amber-400">{errorMessage}</p> : null}

      <form onSubmit={createItem} className="mb-6 flex flex-wrap items-end gap-3 border-b border-zinc-800 pb-6">
        <label className="flex flex-col gap-1 text-sm text-zinc-300">
          分类
          <select
            value={newCategoryId}
            onChange={(event) => setNewCategoryId(event.target.value)}
            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-zinc-50"
          >
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm text-zinc-300">
          菜名
          <input
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
            required
            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-zinc-50"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-zinc-300">
          价格（元）
          <input
            value={newPriceYuan}
            onChange={(event) => setNewPriceYuan(event.target.value)}
            required
            className="w-28 rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-zinc-50"
          />
        </label>
        <button
          type="submit"
          disabled={creating}
          className="rounded bg-zinc-100 px-3 py-1.5 text-sm font-medium text-zinc-900 disabled:opacity-50"
        >
          新建菜品
        </button>
      </form>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm text-zinc-200">
          <thead className="text-zinc-500">
            <tr>
              <th className="py-2 pr-3 font-normal">菜名</th>
              <th className="py-2 pr-3 font-normal">分类</th>
              <th className="py-2 pr-3 font-normal">价格</th>
              <th className="py-2 pr-3 font-normal">上架</th>
              <th className="py-2 font-normal">操作</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id} className="border-t border-zinc-800 align-top">
                <td className="py-3 pr-3">
                  {edit?.id === item.id ? (
                    <div className="flex flex-col gap-2">
                      <input
                        value={edit.name}
                        onChange={(event) => setEdit({ ...edit, name: event.target.value })}
                        className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1"
                      />
                      <textarea
                        value={edit.description}
                        onChange={(event) => setEdit({ ...edit, description: event.target.value })}
                        className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1"
                        rows={2}
                      />
                    </div>
                  ) : (
                    <div>
                      <p className="font-medium text-zinc-50">{item.name}</p>
                      <p className="mt-1 text-xs text-zinc-500">{item.description || "—"}</p>
                    </div>
                  )}
                </td>
                <td className="py-3 pr-3">{item.category_name}</td>
                <td className="py-3 pr-3">
                  {edit?.id === item.id ? (
                    <input
                      value={edit.priceYuan}
                      onChange={(event) => setEdit({ ...edit, priceYuan: event.target.value })}
                      className="w-24 rounded border border-zinc-700 bg-zinc-900 px-2 py-1"
                    />
                  ) : (
                    `${formatYuan(item.price_cents)} 元`
                  )}
                </td>
                <td className="py-3 pr-3">{item.is_available ? "上架" : "下架"}</td>
                <td className="py-3">
                  <div className="flex flex-wrap gap-2">
                    {edit?.id === item.id ? (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            void saveEdit();
                          }}
                          className="rounded border border-zinc-500 px-2 py-1 text-xs"
                        >
                          保存
                        </button>
                        <button
                          type="button"
                          onClick={() => setEdit(null)}
                          className="rounded border border-zinc-700 px-2 py-1 text-xs"
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          setEdit({
                            id: item.id,
                            name: item.name,
                            description: item.description,
                            priceYuan: formatYuan(item.price_cents),
                            spicyLevel: String(item.spicy_level),
                            isAvailable: item.is_available,
                            sortOrder: String(item.sort_order),
                          })
                        }
                        className="rounded border border-zinc-600 px-2 py-1 text-xs"
                      >
                        编辑
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        void toggleAvailable(item);
                      }}
                      className="rounded border border-zinc-600 px-2 py-1 text-xs"
                    >
                      {item.is_available ? "下架" : "上架"}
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
