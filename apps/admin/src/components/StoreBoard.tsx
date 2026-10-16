"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

import { IMAGE_ACCEPT, compressImage } from "../lib/image-compress";
import { clearStoredToken, readStoredToken, writeStoredToken } from "../lib/orders";

/** 种子里的假电话：页面上一律标「示例号码」 */
export const DEMO_PHONE_NUMBERS = new Set(["028-8888-0000"]);

type Restaurant = {
  id: string;
  name: string;
  address: string;
  opening_hours: Record<string, string> | null;
  is_open: boolean;
  /** C24b */
  phone?: string | null;
  cover_image?: string | null;
  /** C24d：税率 / 服务费率（万分之一） */
  tax_rate_bp?: number;
  service_fee_bp?: number;
};

/** C24d：「6」（%）→ 600（万分之一）；空 = 0；非法 / 超过 30% → null */
export function percentToBp(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === "") return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const bp = Math.round(Number(trimmed) * 100);
  return bp >= 0 && bp <= 3000 ? bp : null;
}

export function bpToPercent(bp: number | undefined): string {
  if (!bp) return "0";
  return String(bp / 100);
}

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
  const [phone, setPhone] = useState("");
  const [coverImage, setCoverImage] = useState<string | null>(null);
  const [coverDirty, setCoverDirty] = useState(false);
  const [taxText, setTaxText] = useState("0");
  const [serviceText, setServiceText] = useState("0");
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
      setPhone(body.restaurant.phone ?? "");
      setCoverImage(body.restaurant.cover_image ?? null);
      setCoverDirty(false);
      setTaxText(bpToPercent(body.restaurant.tax_rate_bp));
      setServiceText(bpToPercent(body.restaurant.service_fee_bp));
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

    const taxRateBp = percentToBp(taxText);
    const serviceFeeBp = percentToBp(serviceText);
    if (taxRateBp === null || serviceFeeBp === null) {
      setErrorMessage("税率和服务费请填 0–30 之间的数字（最多两位小数）");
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
          phone: phone.trim() === "" ? null : phone.trim(),
          ...(coverDirty ? { coverImage } : {}),
          taxRateBp,
          serviceFeeBp,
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
        const errorBody = (await response.json().catch(() => ({}))) as { error?: string };
        setErrorMessage(
          errorBody.error === "invalid_phone"
            ? "电话只能包含数字、空格、+、- 和括号，最多 30 个字"
            : errorBody.error === "invalid_image"
              ? "头图格式不对（只收 jpeg / webp）"
              : "保存失败：字段格式有误",
        );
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
      setPhone(body.restaurant.phone ?? "");
      setCoverImage(body.restaurant.cover_image ?? null);
      setCoverDirty(false);
      setTaxText(bpToPercent(body.restaurant.tax_rate_bp));
      setServiceText(bpToPercent(body.restaurant.service_fee_bp));
      setErrorMessage(null);
      setSavedMessage("已保存");
      window.setTimeout(() => setSavedMessage(null), 2000);
    } catch {
      setErrorMessage("保存失败");
    }
  }

  async function handleCoverFile(file: File | undefined) {
    if (!file) return;
    try {
      const { dataUrl } = await compressImage(file, "cover");
      setCoverImage(dataUrl);
      setCoverDirty(true);
      // 之前那张被拒的红字提示，换成成功的图后清掉
      setErrorMessage(null);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "图片处理失败");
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
      <p className="mt-1 text-sm text-zinc-400">修改店名、地址、电话、头图、营业时间与营业开关</p>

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
          <span>
            电话
            {DEMO_PHONE_NUMBERS.has(phone.trim()) ? (
              <span className="ml-2 rounded bg-amber-900/60 px-1.5 py-0.5 text-xs text-amber-300">示例号码</span>
            ) : null}
          </span>
          <input
            value={phone}
            maxLength={30}
            inputMode="tel"
            onChange={(event) => setPhone(event.target.value)}
            className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
          />
        </label>
        <div className="flex flex-col gap-2 text-sm text-zinc-300">
          <span>店铺头图（浏览器里压缩到 1600px）</span>
          {coverImage ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={coverImage} alt="店铺头图预览" className="h-32 w-full rounded object-cover" />
          ) : (
            <p className="text-xs text-zinc-500">未设置（顾客页显示渐变色）</p>
          )}
          <div className="flex gap-2">
            <label className="cursor-pointer rounded border border-zinc-600 px-2 py-1 text-xs">
              上传头图
              <input
                type="file"
                accept={IMAGE_ACCEPT}
                aria-label="上传头图"
                className="sr-only"
                onChange={(event) => {
                  void handleCoverFile(event.target.files?.[0]);
                  event.target.value = "";
                }}
              />
            </label>
            {coverImage ? (
              <button
                type="button"
                onClick={() => {
                  setCoverImage(null);
                  setCoverDirty(true);
                }}
                className="rounded border border-zinc-600 px-2 py-1 text-xs"
              >
                删除头图
              </button>
            ) : null}
          </div>
        </div>
        <div className="flex flex-wrap gap-4">
          <label className="flex flex-col gap-1 text-sm text-zinc-300">
            税率 %
            <input
              aria-label="税率 %"
              inputMode="decimal"
              value={taxText}
              onChange={(event) => setTaxText(event.target.value)}
              className="w-28 rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm text-zinc-300">
            服务费 %
            <input
              aria-label="服务费 %"
              inputMode="decimal"
              value={serviceText}
              onChange={(event) => setServiceText(event.target.value)}
              className="w-28 rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
            />
          </label>
          <p className="basis-full text-xs text-zinc-500">
            只影响之后确认的订单；已确认的订单金额不变。服务费按菜品小计算，税按（小计 + 服务费）算。
          </p>
        </div>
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
          <p className="text-xs text-zinc-500">
            选「营业中」后，还要在营业时间内，商场里的店铺头像才是彩色；不在营业时间头像会是灰色（离线）。
          </p>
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
