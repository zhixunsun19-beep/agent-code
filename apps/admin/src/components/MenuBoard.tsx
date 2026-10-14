"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

import {
  ADMIN_TOKEN_KEY,
  clearStoredToken,
  formatYuan,
  readStoredToken,
  writeStoredToken,
} from "../lib/orders";
import { IMAGE_ACCEPT, compressImage } from "../lib/image-compress";

type AdminMenuVariant = {
  id: string;
  name: string;
  price_cents: number;
  is_default: boolean;
  is_available: boolean;
  sort_order: number;
};

type AdminMenuAddon = {
  id: string;
  name: string;
  price_cents: number;
  is_available: boolean;
  sort_order: number;
};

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
  /** C23a */
  spice_choices: number[];
  variants: AdminMenuVariant[];
  addons: AdminMenuAddon[];
  /** C23b：今天的售卖情况 */
  sold_out_today: boolean;
  remaining_today: number | null;
  sold_today: number;
  /** C24b：图片（data URL）、主色、发布开关 */
  image?: string | null;
  image_color?: string | null;
  is_published?: boolean;
};

type AdminMenuCategory = {
  id: string;
  name: string;
  sort_order: number;
  /** C24b：发布开关、供应时间（HH:MM，北京时间） */
  is_published?: boolean;
  available_from?: string | null;
  available_to?: string | null;
  serving_now?: boolean;
};

/** C24b：在数组里把第 index 个往前 / 往后挪一位（越界返回原数组） */
export function moveInList<T>(list: T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta;
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return list;
  const next = list.slice();
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved as T);
  return next;
}

const PATCH_ERROR_TEXT: Record<string, string> = {
  invalid_image: "图片格式不对（只收 jpeg / webp，且不超过约 300 KB）",
  invalid_image_color: "主色格式不对",
  invalid_time: "供应时间要同时填开始和结束（HH:MM）",
  invalid_order: "排序数据过期了，请刷新后再试",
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

/** C23a：编辑中的规格 / 加料行（价格用「元」输入，保存时转整数分） */
type OptionVariantDraft = {
  id?: string;
  name: string;
  priceYuan: string;
  isDefault: boolean;
  isAvailable: boolean;
};

type OptionAddonDraft = {
  id?: string;
  name: string;
  priceYuan: string;
  isAvailable: boolean;
};

type OptionsEdit = {
  itemId: string;
  itemName: string;
  spiceChoices: number[];
  variants: OptionVariantDraft[];
  addons: OptionAddonDraft[];
};

const SPICE_LABELS = ["不辣", "微辣", "中辣", "特辣"] as const;

/** C23a：把一道菜的现有选项摊成可编辑草稿 */
function toOptionsEdit(item: AdminMenuItem): OptionsEdit {
  return {
    itemId: item.id,
    itemName: item.name,
    spiceChoices: [...(item.spice_choices ?? [])],
    variants: (item.variants ?? []).map((variant) => ({
      id: variant.id,
      name: variant.name,
      priceYuan: formatYuan(variant.price_cents),
      isDefault: variant.is_default,
      isAvailable: variant.is_available,
    })),
    addons: (item.addons ?? []).map((addon) => ({
      id: addon.id,
      name: addon.name,
      priceYuan: formatYuan(addon.price_cents),
      isAvailable: addon.is_available,
    })),
  };
}

/** 菜单首次加载失败（5xx / 连接断开）时悄悄重试几次再报错 */
const MENU_LOAD_RETRIES = 2;
const MENU_LOAD_RETRY_MS = 1000;

export function MenuBoard() {
  const [tokenInput, setTokenInput] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [authNeeded, setAuthNeeded] = useState(true);
  const [items, setItems] = useState<AdminMenuItem[]>([]);
  const [categories, setCategories] = useState<AdminMenuCategory[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [edit, setEdit] = useState<EditState | null>(null);
  const [optionsEdit, setOptionsEdit] = useState<OptionsEdit | null>(null);
  /** C23b：「今天还剩几份」编辑中 */
  const [stockEdit, setStockEdit] = useState<{ itemId: string; itemName: string; remaining: string } | null>(
    null,
  );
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

    async function loadMenu(attempt = 0) {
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
          // 开发时后端 tsx watch 重启那一两秒，转发会回 5xx：先悄悄重试，别马上报错
          if (response.status >= 500 && attempt < MENU_LOAD_RETRIES) {
            retryTimer = setTimeout(() => void loadMenu(attempt + 1), MENU_LOAD_RETRY_MS);
            return;
          }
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
        if (cancelled) return;
        // 连接被重置 / 回的不是 JSON：同样先重试，仍失败再提示
        if (attempt < MENU_LOAD_RETRIES) {
          retryTimer = setTimeout(() => void loadMenu(attempt + 1), MENU_LOAD_RETRY_MS);
          return;
        }
        setErrorMessage("网络异常，请稍后刷新重试");
      }
    }

    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    void loadMenu();

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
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
      const errorBody = (await response.json().catch(() => ({}))) as { error?: string };
      setErrorMessage(PATCH_ERROR_TEXT[errorBody.error ?? ""] ?? "价格必须是非负整数分");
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

  /** C24b：通用的带口令请求（401 → 清口令） */
  async function adminSend(method: "PUT" | "PATCH", url: string, body: unknown): Promise<Response | null> {
    const currentToken = tokenRef.current;
    if (!currentToken) return null;
    try {
      const response = await fetch(url, {
        method,
        headers: { Authorization: `Bearer ${currentToken}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (response.status === 401) {
        handleClear();
        setErrorMessage("口令错误或已失效，请重新输入");
        return null;
      }
      return response;
    } catch {
      return null;
    }
  }

  async function errorTextOf(response: Response | null, fallback: string): Promise<string> {
    if (!response) return fallback;
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    return PATCH_ERROR_TEXT[body.error ?? ""] ?? fallback;
  }

  /** C24b：分类上移 / 下移（先改界面，失败恢复原顺序并提示） */
  async function moveCategory(index: number, delta: -1 | 1) {
    const before = categories;
    const next = moveInList(before, index, delta);
    if (next === before) return;
    setCategories(next);
    const response = await adminSend("PUT", "/api/admin/menu/categories/order", { ids: next.map((row) => row.id) });
    if (!response || !response.ok) {
      setCategories(before);
      setErrorMessage(await errorTextOf(response, "排序保存失败，已恢复原顺序"));
      return;
    }
    setErrorMessage(null);
  }

  /** C24b：同一分类里的菜上移 / 下移 */
  async function moveItem(item: AdminMenuItem, delta: -1 | 1) {
    const before = items;
    const siblings = before.filter((row) => row.category_id === item.category_id);
    const index = siblings.findIndex((row) => row.id === item.id);
    const moved = moveInList(siblings, index, delta);
    if (moved === siblings) return;
    let cursor = 0;
    const next = before.map((row) => (row.category_id === item.category_id ? moved[cursor++]! : row));
    setItems(next);
    const response = await adminSend("PUT", `/api/admin/menu/categories/${item.category_id}/items/order`, {
      ids: moved.map((row) => row.id),
    });
    if (!response || !response.ok) {
      setItems(before);
      setErrorMessage(await errorTextOf(response, "排序保存失败，已恢复原顺序"));
      return;
    }
    setErrorMessage(null);
  }

  /** C24b：上传菜品图（浏览器里压缩 + 取主色） */
  async function uploadImage(item: AdminMenuItem, file: File | undefined) {
    if (!file) return;
    try {
      const { dataUrl, color } = await compressImage(file, "item");
      await patchItem(item.id, { image: dataUrl, ...(color ? { image_color: color } : {}) });
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "图片处理失败");
    }
  }

  async function removeImage(item: AdminMenuItem) {
    await patchItem(item.id, { image: null, image_color: null });
  }

  async function toggleItemPublished(item: AdminMenuItem) {
    await patchItem(item.id, { is_published: item.is_published === false });
  }

  async function patchCategory(category: AdminMenuCategory, body: Record<string, unknown>) {
    const response = await adminSend("PATCH", `/api/admin/menu/categories/${category.id}`, body);
    if (!response || !response.ok) {
      setErrorMessage(await errorTextOf(response, "分类保存失败"));
      return;
    }
    const payload = (await response.json().catch(() => ({}))) as { category?: AdminMenuCategory };
    setCategories((prev) =>
      prev.map((row) => (row.id === category.id ? { ...row, ...(payload.category ?? body) } : row)),
    );
    setErrorMessage(null);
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

  /** C23a：整组保存一道菜的规格 / 辣度 / 加料 */
  async function saveOptions() {
    if (!optionsEdit) {
      return;
    }

    const currentToken = tokenRef.current;
    if (!currentToken) {
      return;
    }

    const variants = [];

    for (const draft of optionsEdit.variants) {
      const yuan = Number(draft.priceYuan);
      if (!Number.isFinite(yuan) || yuan < 0) {
        setErrorMessage("规格价格无效");
        return;
      }
      variants.push({
        id: draft.id,
        name: draft.name.trim(),
        price_cents: Math.round(yuan * 100),
        is_default: draft.isDefault,
        is_available: draft.isAvailable,
      });
    }

    const addons = [];

    for (const draft of optionsEdit.addons) {
      const yuan = Number(draft.priceYuan);
      if (!Number.isFinite(yuan) || yuan < 0) {
        setErrorMessage("加料价格无效");
        return;
      }
      addons.push({
        id: draft.id,
        name: draft.name.trim(),
        price_cents: Math.round(yuan * 100),
        is_available: draft.isAvailable,
      });
    }

    try {
      const response = await fetch(`/api/admin/menu/items/${optionsEdit.itemId}/options`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${currentToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          spice_choices: optionsEdit.spiceChoices,
          variants,
          addons,
        }),
      });

      if (response.status === 401) {
        handleClear();
        setErrorMessage("口令错误或已失效，请重新输入");
        return;
      }

      if (response.status === 400) {
        setErrorMessage("选项不合法：非空时恰好一个默认规格、价格非负整数、名字 1–20 字");
        return;
      }

      if (response.status === 409) {
        setErrorMessage("规格或加料名字重复");
        return;
      }

      if (!response.ok) {
        setErrorMessage("保存选项失败");
        return;
      }

      const payload = (await response.json().catch(() => ({}))) as { item?: AdminMenuItem };
      if (!payload.item) {
        setErrorMessage("保存选项失败");
        return;
      }
      const saved = payload.item;
      setItems((prev) => prev.map((row) => (row.id === saved.id ? saved : row)));
      setOptionsEdit(toOptionsEdit(saved));
      setErrorMessage(null);
    } catch {
      setErrorMessage("网络异常，请稍后重试");
    }
  }

  /** C23b：设置某道菜今天的售罄状态 / 剩余份数（remaining_today: null = 不限量） */
  async function putStock(itemId: string, body: Record<string, unknown>) {
    const currentToken = tokenRef.current;
    if (!currentToken) {
      return null;
    }

    try {
      const response = await fetch(`/api/admin/menu/items/${itemId}/stock`, {
        method: "PUT",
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
        setErrorMessage("份数必须是 0–9999 的整数");
        return null;
      }

      if (!response.ok) {
        setErrorMessage("保存失败");
        return null;
      }

      const payload = (await response.json().catch(() => ({}))) as { item?: AdminMenuItem };
      if (!payload.item) {
        setErrorMessage("保存失败");
        return null;
      }
      const saved = payload.item;
      setItems((prev) => prev.map((row) => (row.id === itemId ? saved : row)));
      setErrorMessage(null);
      return saved;
    } catch {
      setErrorMessage("网络异常，请稍后重试");
      return null;
    }
  }

  async function toggleSoldOut(item: AdminMenuItem) {
    await putStock(item.id, { sold_out: !item.sold_out_today });
  }

  /** 保存「今天还剩几份」；传 null = 不限量 */
  async function saveRemaining(value: number | null) {
    if (!stockEdit) {
      return;
    }

    if (value !== null) {
      if (!Number.isInteger(value) || value < 0 || value > 9999) {
        setErrorMessage("份数必须是 0–9999 的整数");
        return;
      }
    }

    const saved = await putStock(stockEdit.itemId, { remaining_today: value });

    if (saved) {
      setStockEdit(null);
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

  const stockRow = stockEdit ? items.find((row) => row.id === stockEdit.itemId) : undefined;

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

      <section className="mb-6 rounded border border-zinc-800 p-4" aria-label="分类管理">
        <h2 className="mb-3 text-sm font-medium text-zinc-100">分类（顺序 / 发布 / 供应时间，北京时间）</h2>
        <ul className="flex flex-col gap-2">
          {categories.map((category, index) => (
            <CategoryRow
              key={category.id}
              category={category}
              first={index === 0}
              last={index === categories.length - 1}
              onMove={(delta) => {
                void moveCategory(index, delta);
              }}
              onPatch={(body) => {
                void patchCategory(category, body);
              }}
            />
          ))}
        </ul>
      </section>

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
                      {item.image ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={item.image}
                          alt={`${item.name} 图片`}
                          className="mb-2 h-16 w-16 rounded object-cover"
                        />
                      ) : item.image_color ? (
                        <span
                          aria-hidden
                          className="mb-2 block h-16 w-16 rounded"
                          style={{ backgroundColor: item.image_color }}
                        />
                      ) : null}
                      <p className="font-medium text-zinc-50">
                        {item.name}
                        {item.is_published === false ? (
                          <span className="ml-2 rounded bg-zinc-800 px-1.5 py-0.5 text-xs text-zinc-400">未发布</span>
                        ) : null}
                        {item.sold_out_today ? (
                          <span className="ml-2 rounded bg-amber-900/60 px-1.5 py-0.5 text-xs text-amber-300">
                            今日售罄
                          </span>
                        ) : null}
                      </p>
                      <p className="mt-1 text-xs text-zinc-500">{item.description || "—"}</p>
                      <p className="mt-1 text-xs text-zinc-400">
                        今天已卖 {item.sold_today} 份 ·{" "}
                        {item.remaining_today === null ? "不限" : `剩 ${item.remaining_today} 份`}
                      </p>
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
                      aria-label={`上移 ${item.name}`}
                      onClick={() => {
                        void moveItem(item, -1);
                      }}
                      className="rounded border border-zinc-600 px-2 py-1 text-xs"
                    >
                      上移
                    </button>
                    <button
                      type="button"
                      aria-label={`下移 ${item.name}`}
                      onClick={() => {
                        void moveItem(item, 1);
                      }}
                      className="rounded border border-zinc-600 px-2 py-1 text-xs"
                    >
                      下移
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void toggleItemPublished(item);
                      }}
                      className="rounded border border-zinc-600 px-2 py-1 text-xs"
                    >
                      {item.is_published === false ? "发布" : "取消发布"}
                    </button>
                    <label className="cursor-pointer rounded border border-zinc-600 px-2 py-1 text-xs">
                      {item.image ? "换图" : "上传图片"}
                      <input
                        type="file"
                        accept={IMAGE_ACCEPT}
                        aria-label={`上传图片 ${item.name}`}
                        className="sr-only"
                        onChange={(event) => {
                          void uploadImage(item, event.target.files?.[0]);
                          event.target.value = "";
                        }}
                      />
                    </label>
                    {item.image ? (
                      <button
                        type="button"
                        onClick={() => {
                          void removeImage(item);
                        }}
                        className="rounded border border-zinc-600 px-2 py-1 text-xs"
                      >
                        删除图片
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setOptionsEdit(toOptionsEdit(item))}
                      className="rounded border border-zinc-600 px-2 py-1 text-xs"
                    >
                      规格/加料
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void toggleSoldOut(item);
                      }}
                      className="rounded border border-zinc-600 px-2 py-1 text-xs"
                    >
                      {item.sold_out_today ? "恢复供应" : "今日售罄"}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setStockEdit({
                          itemId: item.id,
                          itemName: item.name,
                          remaining: item.remaining_today === null ? "" : String(item.remaining_today),
                        })
                      }
                      className="rounded border border-zinc-600 px-2 py-1 text-xs"
                    >
                      今日份数
                    </button>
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

      {optionsEdit ? (
        <section className="mt-6 rounded border border-zinc-700 p-4">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-medium text-zinc-100">
              选项：{optionsEdit.itemName}（规格 / 辣度 / 加料）
            </h2>
            <button
              type="button"
              onClick={() => setOptionsEdit(null)}
              className="rounded border border-zinc-700 px-2 py-1 text-xs text-zinc-300"
            >
              关闭
            </button>
          </div>

          <fieldset className="mb-5">
            <legend className="text-xs text-zinc-400">可选辣度（勾上的顾客才能选）</legend>
            <div className="mt-2 flex flex-wrap gap-4">
              {SPICE_LABELS.map((label, level) => (
                <label key={label} className="flex items-center gap-1 text-xs text-zinc-300">
                  <input
                    type="checkbox"
                    checked={optionsEdit.spiceChoices.includes(level)}
                    onChange={(event) =>
                      setOptionsEdit({
                        ...optionsEdit,
                        spiceChoices: event.target.checked
                          ? [...optionsEdit.spiceChoices, level].sort((a, b) => a - b)
                          : optionsEdit.spiceChoices.filter((value) => value !== level),
                      })
                    }
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>

          <div className="mb-5">
            <div className="mb-2 flex items-center justify-between">
              <p className="text-xs text-zinc-400">规格（有规格时必须恰好一个默认）</p>
              <button
                type="button"
                onClick={() =>
                  setOptionsEdit({
                    ...optionsEdit,
                    variants: [
                      ...optionsEdit.variants,
                      {
                        name: "",
                        priceYuan: "",
                        isDefault: optionsEdit.variants.length === 0,
                        isAvailable: true,
                      },
                    ],
                  })
                }
                className="rounded border border-zinc-600 px-2 py-1 text-xs text-zinc-300"
              >
                加规格
              </button>
            </div>
            <div className="space-y-2">
              {optionsEdit.variants.map((variant, index) => (
                <div
                  key={variant.id ?? `new-variant-${index}`}
                  className="flex flex-wrap items-center gap-3 text-xs text-zinc-300"
                >
                  <input
                    value={variant.name}
                    onChange={(event) =>
                      setOptionsEdit({
                        ...optionsEdit,
                        variants: optionsEdit.variants.map((row, i) =>
                          i === index ? { ...row, name: event.target.value } : row,
                        ),
                      })
                    }
                    placeholder="规格名"
                    className="w-28 rounded border border-zinc-700 bg-zinc-900 px-2 py-1"
                  />
                  <input
                    value={variant.priceYuan}
                    onChange={(event) =>
                      setOptionsEdit({
                        ...optionsEdit,
                        variants: optionsEdit.variants.map((row, i) =>
                          i === index ? { ...row, priceYuan: event.target.value } : row,
                        ),
                      })
                    }
                    placeholder="价格(元)"
                    className="w-24 rounded border border-zinc-700 bg-zinc-900 px-2 py-1"
                  />
                  <label className="flex items-center gap-1">
                    <input
                      type="radio"
                      name="option-default-variant"
                      checked={variant.isDefault}
                      onChange={() =>
                        setOptionsEdit({
                          ...optionsEdit,
                          variants: optionsEdit.variants.map((row, i) => ({
                            ...row,
                            isDefault: i === index,
                          })),
                        })
                      }
                    />
                    默认
                  </label>
                  <label className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={!variant.isAvailable}
                      onChange={(event) =>
                        setOptionsEdit({
                          ...optionsEdit,
                          variants: optionsEdit.variants.map((row, i) =>
                            i === index ? { ...row, isAvailable: !event.target.checked } : row,
                          ),
                        })
                      }
                    />
                    停用
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setOptionsEdit({
                        ...optionsEdit,
                        variants: optionsEdit.variants.filter((_, i) => i !== index),
                      })
                    }
                    className="rounded border border-zinc-700 px-2 py-1"
                  >
                    移除
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="mb-5">
            <div className="mb-2 flex items-center justify-between">
              <p className="text-xs text-zinc-400">加料（每样顾客最多选一次）</p>
              <button
                type="button"
                onClick={() =>
                  setOptionsEdit({
                    ...optionsEdit,
                    addons: [...optionsEdit.addons, { name: "", priceYuan: "", isAvailable: true }],
                  })
                }
                className="rounded border border-zinc-600 px-2 py-1 text-xs text-zinc-300"
              >
                加加料
              </button>
            </div>
            <div className="space-y-2">
              {optionsEdit.addons.map((addon, index) => (
                <div
                  key={addon.id ?? `new-addon-${index}`}
                  className="flex flex-wrap items-center gap-3 text-xs text-zinc-300"
                >
                  <input
                    value={addon.name}
                    onChange={(event) =>
                      setOptionsEdit({
                        ...optionsEdit,
                        addons: optionsEdit.addons.map((row, i) =>
                          i === index ? { ...row, name: event.target.value } : row,
                        ),
                      })
                    }
                    placeholder="加料名"
                    className="w-28 rounded border border-zinc-700 bg-zinc-900 px-2 py-1"
                  />
                  <input
                    value={addon.priceYuan}
                    onChange={(event) =>
                      setOptionsEdit({
                        ...optionsEdit,
                        addons: optionsEdit.addons.map((row, i) =>
                          i === index ? { ...row, priceYuan: event.target.value } : row,
                        ),
                      })
                    }
                    placeholder="价格(元)"
                    className="w-24 rounded border border-zinc-700 bg-zinc-900 px-2 py-1"
                  />
                  <label className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={!addon.isAvailable}
                      onChange={(event) =>
                        setOptionsEdit({
                          ...optionsEdit,
                          addons: optionsEdit.addons.map((row, i) =>
                            i === index ? { ...row, isAvailable: !event.target.checked } : row,
                          ),
                        })
                      }
                    />
                    停用
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setOptionsEdit({
                        ...optionsEdit,
                        addons: optionsEdit.addons.filter((_, i) => i !== index),
                      })
                    }
                    className="rounded border border-zinc-700 px-2 py-1"
                  >
                    移除
                  </button>
                </div>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              void saveOptions();
            }}
            className="rounded bg-zinc-100 px-3 py-1.5 text-sm font-medium text-zinc-900"
          >
            保存选项
          </button>
        </section>
      ) : null}

      {stockEdit ? (
        <section className="mt-6 rounded border border-zinc-700 p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-medium text-zinc-100">今日份数：{stockEdit.itemName}</h2>
            <button
              type="button"
              onClick={() => setStockEdit(null)}
              className="rounded border border-zinc-700 px-2 py-1 text-xs text-zinc-300"
            >
              关闭
            </button>
          </div>

          <p className="mb-3 text-xs text-zinc-400">
            今天已卖 {stockRow?.sold_today ?? 0} 份 ·{" "}
            {stockRow?.remaining_today === null || stockRow?.remaining_today === undefined
              ? "不限"
              : `剩 ${stockRow.remaining_today} 份`}
            {stockRow?.sold_out_today ? "（今日售罄）" : ""}
          </p>

          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-sm text-zinc-300">
              今天还剩几份
              <input
                value={stockEdit.remaining}
                onChange={(event) => setStockEdit({ ...stockEdit, remaining: event.target.value })}
                placeholder="份数"
                className="w-24 rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-zinc-50"
              />
            </label>
            <button
              type="button"
              onClick={() => {
                void saveRemaining(Number(stockEdit.remaining));
              }}
              className="rounded bg-zinc-100 px-3 py-1.5 text-sm font-medium text-zinc-900"
            >
              保存
            </button>
            <button
              type="button"
              onClick={() => {
                void saveRemaining(null);
              }}
              className="rounded border border-zinc-600 px-3 py-1.5 text-sm text-zinc-300"
            >
              不限
            </button>
          </div>
        </section>
      ) : null}
    </main>
  );
}

/** C24b：一行分类 —— 上移 / 下移、发布开关、供应时间 */
function CategoryRow({
  category,
  first,
  last,
  onMove,
  onPatch,
}: {
  category: AdminMenuCategory;
  first: boolean;
  last: boolean;
  onMove: (delta: -1 | 1) => void;
  onPatch: (body: Record<string, unknown>) => void;
}) {
  const [from, setFrom] = useState(category.available_from ?? "");
  const [to, setTo] = useState(category.available_to ?? "");

  return (
    <li className="flex flex-wrap items-center gap-2 text-sm text-zinc-200">
      <span className="min-w-20 font-medium text-zinc-50">{category.name}</span>
      {category.is_published === false ? <span className="text-xs text-zinc-500">未发布</span> : null}
      <button
        type="button"
        aria-label={`上移分类 ${category.name}`}
        disabled={first}
        onClick={() => onMove(-1)}
        className="rounded border border-zinc-600 px-2 py-0.5 text-xs disabled:opacity-40"
      >
        上移
      </button>
      <button
        type="button"
        aria-label={`下移分类 ${category.name}`}
        disabled={last}
        onClick={() => onMove(1)}
        className="rounded border border-zinc-600 px-2 py-0.5 text-xs disabled:opacity-40"
      >
        下移
      </button>
      <button
        type="button"
        onClick={() => onPatch({ is_published: category.is_published === false })}
        className="rounded border border-zinc-600 px-2 py-0.5 text-xs"
      >
        {category.is_published === false ? "发布分类" : "取消发布分类"}
      </button>
      <label className="flex items-center gap-1 text-xs text-zinc-400">
        供应
        <input
          type="time"
          aria-label={`${category.name} 开始供应`}
          value={from}
          onChange={(event) => setFrom(event.target.value)}
          className="rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 text-zinc-50"
        />
        –
        <input
          type="time"
          aria-label={`${category.name} 结束供应`}
          value={to}
          onChange={(event) => setTo(event.target.value)}
          className="rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 text-zinc-50"
        />
      </label>
      <button
        type="button"
        onClick={() => onPatch({ available_from: from || null, available_to: to || null })}
        className="rounded border border-zinc-600 px-2 py-0.5 text-xs"
      >
        保存供应时间
      </button>
      {from || to ? (
        <button
          type="button"
          onClick={() => {
            setFrom("");
            setTo("");
            onPatch({ available_from: null, available_to: null });
          }}
          className="rounded border border-zinc-700 px-2 py-0.5 text-xs text-zinc-400"
        >
          全天供应
        </button>
      ) : null}
    </li>
  );
}
