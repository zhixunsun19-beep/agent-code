"use client";

/**
 * C33c：店主自助开通表单（3001）。
 * 上限数字不在前端写死：从 GET /api/admin/mall/shop-onboard/rules 读服务端同一份常量。
 * 超上限 → 字段下红字「请写短一点」并且不让保存；服务端也会再校验一遍。
 */

import { useCallback, useEffect, useState, type FormEvent } from "react";

export type OnboardRules = {
  categories: string[];
  faq: { maxItems: number; maxQuestionChars: number; maxAnswerChars: number };
  description_max_chars: number;
  name_max_chars: number;
  location_max_chars: number;
  too_long_message: string;
  miniapp_domains: string[];
};

export type OnboardShop = {
  agent_id: string;
  name: string;
  category: string;
  floor: number | null;
  unit_number: string | null;
  opening_hours: string | null;
  description: string;
  faq: Array<{ q: string; a: string }>;
  miniapp_url: string | null;
  mobile_entries?: Array<{ url?: string; verified?: boolean }>;
  is_published: boolean;
  review_status?: "draft" | "pending" | "published" | "rejected";
  rejection_reason?: string | null;
  status_label: string;
};

type FaqRow = { q: string; a: string };

const chars = (s: string) => [...s].length;

/** 只做长度类的前端拦截（数字来自服务端规则）；其余格式以服务端返回为准 */
export function localLengthErrors(
  rules: OnboardRules | null,
  form: { name: string; description: string; unit_number: string; faq: FaqRow[] },
): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!rules) return errors;
  const tooLong = rules.too_long_message;
  if (chars(form.name.trim()) > rules.name_max_chars) errors.name = tooLong;
  if (chars(form.description.trim()) > rules.description_max_chars) errors.description = tooLong;
  if (chars(form.unit_number.trim()) > rules.location_max_chars) errors.unit_number = tooLong;
  if (form.faq.length > rules.faq.maxItems) errors.faq = `${tooLong}（最多 ${rules.faq.maxItems} 条）`;
  form.faq.forEach((row, i) => {
    if (chars(row.q.trim()) > rules.faq.maxQuestionChars)
      errors[`faq.${i}.q`] = `${tooLong}（问题最多 ${rules.faq.maxQuestionChars} 字）`;
    if (chars(row.a.trim()) > rules.faq.maxAnswerChars)
      errors[`faq.${i}.a`] = `${tooLong}（回答最多 ${rules.faq.maxAnswerChars} 字）`;
  });
  return errors;
}

const inputCls = "rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50";

/** 实时显示还能写几个字；超了显示「超出 N 字」并标红 */
function CharsLeft({ id, value, max }: { id: string; value: string; max: number | undefined }) {
  if (max === undefined) return null;
  const left = max - chars(value.trim());
  return (
    <span
      className={`text-xs ${left < 0 ? "text-rose-400" : "text-zinc-500"}`}
      data-testid={`left-${id}`}
    >
      {left >= 0 ? `还能写 ${left} 字` : `超出 ${-left} 字`}
    </span>
  );
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <span className="text-xs text-rose-400" data-testid={`err-${id}`}>
      {message}
    </span>
  );
}

export function ShopOnboardForm({
  token,
  onChanged,
  role = "ops",
  initialShop = null,
}: {
  token: string;
  onChanged?: () => void;
  role?: "ops" | "shop";
  initialShop?: OnboardShop | null;
}) {
  const [rules, setRules] = useState<OnboardRules | null>(null);
  const [name, setName] = useState("");
  const [category, setCategory] = useState("");
  const [floor, setFloor] = useState("");
  const [unitNumber, setUnitNumber] = useState("");
  const [hours, setHours] = useState("10:00-22:00");
  const [description, setDescription] = useState("");
  const [miniappUrl, setMiniappUrl] = useState("");
  const [verifiedLink, setVerifiedLink] = useState(false);
  const [faq, setFaq] = useState<FaqRow[]>([{ q: "", a: "" }]);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [shop, setShop] = useState<OnboardShop | null>(initialShop);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!initialShop) return;
    setShop(initialShop);
    setName(initialShop.name);
    setCategory(initialShop.category);
    setFloor(initialShop.floor == null ? "" : String(initialShop.floor));
    setUnitNumber(initialShop.unit_number ?? "");
    setHours(initialShop.opening_hours ?? "10:00-22:00");
    setDescription(initialShop.description);
    setMiniappUrl(initialShop.miniapp_url ?? "");
    setVerifiedLink(initialShop.mobile_entries?.some((entry) => entry.verified === true) === true);
    setFaq(initialShop.faq.length > 0 ? initialShop.faq : [{ q: "", a: "" }]);
  }, [initialShop]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const res = await fetch("/api/admin/mall/shop-onboard/rules", {
          headers: { authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const body = (await res.json()) as Partial<OnboardRules>;
        if (alive && body && Array.isArray(body.categories) && body.faq) setRules(body as OnboardRules);
      } catch {
        // 读不到规则时只靠服务端校验
      }
    })();
    return () => {
      alive = false;
    };
  }, [token]);

  const filledFaq = faq.filter((r) => r.q.trim() || r.a.trim());
  const localErrors = localLengthErrors(rules, { name, description, unit_number: unitNumber, faq });
  const errors = { ...serverErrors, ...localErrors };
  const hasLocalErrors = Object.keys(localErrors).length > 0;
  const maxItems = rules?.faq.maxItems ?? Infinity;

  const handleSave = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      setMessage(null);
      if (hasLocalErrors) {
        setMessage(rules?.too_long_message ?? "请写短一点");
        return;
      }
      setBusy(true);
      try {
        const payload = {
          name,
          category,
          floor: floor.trim() === "" ? null : floor.trim(),
          unit_number: unitNumber,
          opening_hours: hours,
          description,
          faq: filledFaq,
          miniapp_url: miniappUrl.trim() || null,
          mobile_entries: miniappUrl.trim()
            ? [
                {
                  platform: "wechat_mp",
                  label: "店铺外链",
                  search_hint: name.trim() || "店铺",
                  url: miniappUrl.trim(),
                  verified: role === "ops" && verifiedLink,
                },
              ]
            : [],
        };
        const res = await fetch(
          shop ? `/api/admin/mall/shop-onboard/${shop.agent_id}` : "/api/admin/mall/shop-onboard",
          {
            method: shop ? "PATCH" : "POST",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify(payload),
          },
        );
        const body = (await res.json().catch(() => ({}))) as {
          fields?: Record<string, string>;
          shop?: OnboardShop;
        };
        if (res.status === 400) {
          setServerErrors(body.fields ?? {});
          setMessage("有几项没填对，请看红字");
          return;
        }
        if (!res.ok || !body.shop) {
          setMessage("保存失败，请稍后再试");
          return;
        }
        setServerErrors({});
        setShop(body.shop);
        setMessage(
          role === "shop"
            ? "已保存。点「提交审核」后等商场运营处理，顾客还看不见。"
            : body.shop.is_published
              ? "已保存，已上架（改动马上生效）"
              : "已保存，未上架",
        );
        onChanged?.();
      } finally {
        setBusy(false);
      }
    },
    [hasLocalErrors, rules, name, category, floor, unitNumber, hours, description, filledFaq, miniappUrl, verifiedLink, shop, token, onChanged, role],
  );

  const submitReview = useCallback(async () => {
    if (!shop) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/mall/shop-onboard/${shop.agent_id}/submit`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      });
      const body = (await res.json().catch(() => ({}))) as { shop?: OnboardShop };
      if (!res.ok || !body.shop) {
        setMessage("提交审核失败");
        return;
      }
      setShop(body.shop);
      setMessage("已提交审核，顾客暂时看不见这家店");
      onChanged?.();
    } finally {
      setBusy(false);
    }
  }, [shop, token, onChanged]);

  const setPublished = useCallback(
    async (publish: boolean) => {
      if (!shop) return;
      setBusy(true);
      try {
        if (publish) {
          const submitted = await fetch(`/api/admin/mall/shop-onboard/${shop.agent_id}/submit`, {
            method: "POST",
            headers: { authorization: `Bearer ${token}` },
          });
          if (!submitted.ok) {
            setMessage("上架失败");
            return;
          }
        }
        const res = await fetch(
          `/api/admin/mall/generic-merchants/${shop.agent_id}/${publish ? "approve" : "unpublish"}`,
          { method: "POST", headers: { authorization: `Bearer ${token}` } },
        );
        const body = (await res.json().catch(() => ({}))) as { shop?: OnboardShop };
        if (!res.ok || !body.shop) {
          setMessage(publish ? "上架失败" : "下架失败");
          return;
        }
        setShop(body.shop);
        setMessage(body.shop.status_label);
        onChanged?.();
      } finally {
        setBusy(false);
      }
    },
    [shop, token, onChanged],
  );

  const resetForm = () => {
    setShop(null);
    setName("");
    setCategory("");
    setFloor("");
    setUnitNumber("");
    setHours("10:00-22:00");
    setDescription("");
    setMiniappUrl("");
    setVerifiedLink(false);
    setFaq([{ q: "", a: "" }]);
    setServerErrors({});
    setMessage(null);
  };

  return (
    <section
      className="mt-8 space-y-3 rounded border border-emerald-900 bg-zinc-950/40 p-4"
      data-testid="shop-onboard"
    >
      <h2 className="text-lg font-medium text-zinc-50">
        {role === "shop" ? "店主资料（只能改自家店）" : "新店开通（店主填表）"}
      </h2>
      <p className="text-xs text-zinc-500">
        {role === "shop"
          ? "保存资料不会上架。点「提交审核」后状态为待审；通过或驳回由商场运营处理。无核实 URL 不编链接；只能填白名单 https。"
          : "保存只建草稿，不等于上架。店主入口提交后，请到待审列表通过或驳回。本页「上架」仅运营直通。无核实 URL 不编链接；只能填白名单 https。"}
      </p>
      <form onSubmit={handleSave} className="space-y-3" noValidate>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm text-zinc-300">
            店名
            <input aria-label="开通-店名" value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
            <FieldError id="name" message={errors.name} />
          </label>
          <label className="flex flex-col gap-1 text-sm text-zinc-300">
            品类
            <select aria-label="开通-品类" value={category} onChange={(e) => setCategory(e.target.value)} className={inputCls}>
              <option value="">请选择</option>
              {(rules?.categories ?? []).map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <FieldError id="category" message={errors.category} />
          </label>
          <label className="flex flex-col gap-1 text-sm text-zinc-300">
            楼层
            <input aria-label="开通-楼层" value={floor} onChange={(e) => setFloor(e.target.value)} className={inputCls} placeholder="如 3，地下一层填 -1" />
            <FieldError id="floor" message={errors.floor} />
          </label>
          <label className="flex flex-col gap-1 text-sm text-zinc-300">
            位置（铺位号）
            <input aria-label="开通-位置" value={unitNumber} onChange={(e) => setUnitNumber(e.target.value)} className={inputCls} placeholder="如 L3-08" />
            <FieldError id="unit_number" message={errors.unit_number} />
          </label>
          <label className="flex flex-col gap-1 text-sm text-zinc-300">
            营业时间
            <input aria-label="开通-营业时间" value={hours} onChange={(e) => setHours(e.target.value)} className={inputCls} placeholder="10:00-22:00" />
            <FieldError id="opening_hours" message={errors.opening_hours} />
          </label>
          <label className="flex flex-col gap-1 text-sm text-zinc-300">
            小程序链接（可空）
            <input aria-label="开通-小程序链接" value={miniappUrl} onChange={(e) => setMiniappUrl(e.target.value)} className={inputCls} placeholder="https://mp.weixin.qq.com/..." />
            <FieldError id="miniapp_url" message={errors.miniapp_url} />
          </label>
        </div>
        {role === "ops" ? (
          <label className="flex items-center gap-2 text-sm text-zinc-300">
            <input
              type="checkbox"
              aria-label="开通-外链已核验"
              checked={verifiedLink}
              onChange={(event) => setVerifiedLink(event.target.checked)}
            />
            外链已核验（须白名单 https；未勾选时顾客端不可点）
          </label>
        ) : (
          <p className="text-xs text-zinc-500">外链是否可点由商场运营核验，店主不能自己勾选。</p>
        )}
        <label className="flex flex-col gap-1 text-sm text-zinc-300">
          一句话介绍{rules ? `（最多 ${rules.description_max_chars} 字）` : ""}
          <textarea aria-label="开通-介绍" value={description} onChange={(e) => setDescription(e.target.value)} rows={2} className={inputCls} />
          <FieldError id="description" message={errors.description} />
        </label>
        <fieldset className="space-y-2 text-sm text-zinc-300">
          <legend>
            常见问答
            {rules
              ? `（最多 ${rules.faq.maxItems} 条；问题 ≤${rules.faq.maxQuestionChars} 字，回答 ≤${rules.faq.maxAnswerChars} 字）`
              : ""}
          </legend>
          {faq.map((row, i) => (
            <div key={i} className="grid gap-2 sm:grid-cols-[1fr_2fr_auto]">
              <div className="flex flex-col">
                <input
                  aria-label={`问题${i + 1}`}
                  value={row.q}
                  onChange={(e) => setFaq(faq.map((r, j) => (j === i ? { ...r, q: e.target.value } : r)))}
                  className={inputCls}
                  placeholder="能外送吗"
                />
                <CharsLeft id={`faq.${i}.q`} value={row.q} max={rules?.faq.maxQuestionChars} />
                <FieldError id={`faq.${i}.q`} message={errors[`faq.${i}.q`]} />
              </div>
              <div className="flex flex-col">
                <input
                  aria-label={`回答${i + 1}`}
                  value={row.a}
                  onChange={(e) => setFaq(faq.map((r, j) => (j === i ? { ...r, a: e.target.value } : r)))}
                  className={inputCls}
                  placeholder="不外送"
                />
                <CharsLeft id={`faq.${i}.a`} value={row.a} max={rules?.faq.maxAnswerChars} />
                <FieldError id={`faq.${i}.a`} message={errors[`faq.${i}.a`]} />
              </div>
              <button
                type="button"
                className="rounded border border-zinc-700 px-2 text-xs text-zinc-300"
                onClick={() => setFaq(faq.filter((_, j) => j !== i))}
              >
                删除
              </button>
            </div>
          ))}
          <FieldError id="faq" message={errors.faq} />
          <button
            type="button"
            className="rounded border border-zinc-700 px-3 py-1 text-xs text-zinc-300 disabled:opacity-40"
            disabled={faq.length >= maxItems}
            onClick={() => setFaq([...faq, { q: "", a: "" }])}
          >
            加一条问答
          </button>
        </fieldset>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={busy || hasLocalErrors}
            className="rounded bg-emerald-500 px-4 py-2 text-sm font-medium text-zinc-950 disabled:opacity-40"
          >
            保存
          </button>
          {role === "shop" && shop ? (
            <button
              type="button"
              aria-busy={busy}
              onClick={() => {
                if (busy) return;
                void submitReview();
              }}
              className="rounded bg-sky-500 px-4 py-2 text-sm font-medium text-zinc-950"
            >
              提交审核
            </button>
          ) : null}
          {role === "ops" && shop ? (
            shop.is_published ? (
              <button type="button" disabled={busy} onClick={() => void setPublished(false)} className="rounded border border-zinc-600 px-4 py-2 text-sm text-zinc-100">
                下架
              </button>
            ) : (
              <button type="button" disabled={busy} onClick={() => void setPublished(true)} className="rounded bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900">
                上架
              </button>
            )
          ) : null}
          {role === "ops" && shop ? (
            <button type="button" onClick={resetForm} className="text-xs text-zinc-400 underline">
              再开一家
            </button>
          ) : null}
          {shop ? (
            <span className="text-sm text-zinc-300" data-testid="onboard-status">
              状态：{shop.status_label}
            </span>
          ) : null}
          {shop?.review_status === "rejected" && shop.rejection_reason ? (
            <p className="text-sm text-rose-300" data-testid="rejection-reason">
              驳回原因：{shop.rejection_reason}。改完可再提交审核。
            </p>
          ) : null}
        </div>
        {hasLocalErrors ? (
          <p className="text-sm text-rose-400" data-testid="onboard-too-long">
            {rules?.too_long_message ?? "请写短一点"}
          </p>
        ) : null}
        {message ? (
          <p className="text-sm text-amber-300" data-testid="onboard-message">
            {message}
          </p>
        ) : null}
      </form>
    </section>
  );
}
