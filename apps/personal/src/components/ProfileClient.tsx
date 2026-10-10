"use client";

import { FormEvent, useEffect, useState } from "react";

type Companion = { id?: string; label: string; dietary: string | null };
type Memory = { id: string; content: string };

type Profile = {
  display_name: string | null;
  phone: string | null;
  dietary: string | null;
  taste: string | null;
  default_budget_yuan: number | null;
  onboarded: boolean;
  companions: Companion[];
  memories: Memory[];
};

export function ProfileClient() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [step, setStep] = useState(0);
  const [savedHint, setSavedHint] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [phone, setPhone] = useState("");
  const [dietary, setDietary] = useState("");
  const [taste, setTaste] = useState("");
  const [companions, setCompanions] = useState<Companion[]>([]);
  const [newLabel, setNewLabel] = useState("");
  const [newDietary, setNewDietary] = useState("");
  const [budget, setBudget] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void fetch("/api/personal/profile")
      .then((r) => r.json())
      .then((body: Profile) => {
        setProfile(body);
        setDisplayName(body.display_name ?? "");
        setPhone(body.phone ?? "");
        setDietary(body.dietary ?? "");
        setTaste(body.taste ?? "");
        setBudget(body.default_budget_yuan ? String(body.default_budget_yuan) : "");
        setCompanions(body.companions ?? []);
      })
      .catch(() => setError("读不到资料"));
  }, []);

  async function persist(onboarded: boolean, nextCompanions?: Companion[]) {
    const budgetNumber = budget.trim() ? Number(budget) : null;
    const list = nextCompanions ?? companions;
    const response = await fetch("/api/personal/profile", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        display_name: displayName.trim() || null,
        phone: phone.trim() || null,
        dietary: dietary.trim() || null,
        taste: taste.trim() || null,
        default_budget_yuan: budgetNumber && budgetNumber > 0 ? budgetNumber : null,
        onboarded,
        companions: list
          .filter((item) => item.label.trim())
          .map((item) => ({
            label: item.label.trim(),
            dietary: item.dietary?.trim() || null,
          })),
      }),
    });
    if (!response.ok) {
      setSavedHint(null);
      setError("保存失败，请稍后再试");
      return;
    }
    const saved = (await response.json()) as Profile;
    setProfile(saved);
    setCompanions(saved.companions);
    setStep(0);
    setError(null);
    setSavedHint(`已保存 ${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Shanghai" })}`);
  }

  async function removeMemory(id: string) {
    const response = await fetch(`/api/personal/memories/${id}`, { method: "DELETE" });
    if (!response.ok) {
      setError("删除失败");
      return;
    }
    setProfile((current) =>
      current
        ? { ...current, memories: current.memories.filter((item) => item.id !== id) }
        : current,
    );
  }

  async function removeCompanion(id: string | undefined, index: number) {
    if (id) {
      const response = await fetch(`/api/personal/companions/${id}`, { method: "DELETE" });
      if (!response.ok) {
        setError("删除失败");
        return;
      }
    }
    const next = companions.filter((_, i) => i !== index);
    setCompanions(next);
    await persist(true, next);
  }

  function addCompanion(event: FormEvent) {
    event.preventDefault();
    const label = newLabel.trim();
    if (!label) return;
    const next = [...companions, { label, dietary: newDietary.trim() || null }];
    setCompanions(next);
    setNewLabel("");
    setNewDietary("");
    void persist(true, next);
  }

  function skip() {
    if (step >= 4) {
      void persist(true);
      return;
    }
    setStep((n) => n + 1);
  }

  function next(event: FormEvent) {
    event.preventDefault();
    if (step === 3 && newLabel.trim()) {
      setCompanions((list) => [
        ...list,
        { label: newLabel.trim(), dietary: newDietary.trim() || null },
      ]);
      setNewLabel("");
      setNewDietary("");
    }
    if (step >= 4) {
      void persist(true);
      return;
    }
    setStep((n) => n + 1);
  }

  if (!profile) {
    return <p className="text-sm text-neutral-500">加载资料…</p>;
  }

  const wizard = !profile.onboarded;

  return (
    <div className="flex flex-col gap-4">
      <header className="space-y-1">
        <a className="text-sm text-neutral-500 underline" href="/">
          回首页
        </a>
        <h1 className="text-2xl font-semibold">我的资料</h1>
        <p className="text-sm text-neutral-600">没填的就空着。这里记的是虚拟资料，不是真实证件。称呼与手机以这里为准。</p>
      </header>
      {error ? <p className="text-sm text-red-600">{error}</p> : null}

      {wizard ? (
        <form className="space-y-3 rounded-xl border border-neutral-200 bg-white p-4" onSubmit={next}>
          <p className="text-xs text-neutral-500">第 {step + 1} / 5 个问题，都可以跳过</p>
          {step === 0 ? (
            <label className="block text-sm">
              你的称呼？
              <input
                className="mt-1 w-full rounded border border-neutral-300 px-2 py-1"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </label>
          ) : null}
          {step === 1 ? (
            <label className="block text-sm">
              手机号（可以空着）
              <input
                className="mt-1 w-full rounded border border-neutral-300 px-2 py-1"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
            </label>
          ) : null}
          {step === 2 ? (
            <div className="space-y-2 text-sm">
              <label className="block">
                忌口
                <input
                  className="mt-1 w-full rounded border border-neutral-300 px-2 py-1"
                  value={dietary}
                  onChange={(e) => setDietary(e.target.value)}
                  placeholder="例如不吃香菜"
                />
              </label>
              <label className="block">
                口味
                <input
                  className="mt-1 w-full rounded border border-neutral-300 px-2 py-1"
                  value={taste}
                  onChange={(e) => setTaste(e.target.value)}
                />
              </label>
            </div>
          ) : null}
          {step === 3 ? (
            <div className="space-y-2 text-sm">
              <p>常去的人，只记称呼和忌口</p>
              <input
                className="w-full rounded border border-neutral-300 px-2 py-1"
                placeholder="例如女朋友"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
              />
              <input
                className="w-full rounded border border-neutral-300 px-2 py-1"
                placeholder="例如不吃辣"
                value={newDietary}
                onChange={(e) => setNewDietary(e.target.value)}
              />
            </div>
          ) : null}
          {step === 4 ? (
            <label className="block text-sm">
              默认预算（元）
              <input
                className="mt-1 w-full rounded border border-neutral-300 px-2 py-1"
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                inputMode="numeric"
              />
            </label>
          ) : null}
          <div className="flex gap-2">
            <button type="submit" className="rounded bg-neutral-900 px-3 py-2 text-sm text-white">
              {step >= 4 ? "保存" : "下一题"}
            </button>
            <button type="button" className="rounded border border-neutral-400 px-3 py-2 text-sm" onClick={skip}>
              跳过
            </button>
          </div>
        </form>
      ) : (
        <>
          <form
            className="space-y-3 rounded-xl border border-neutral-200 bg-white p-4 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              void persist(true);
            }}
          >
            <label className="block">
              你的称呼
              <input
                className="mt-1 w-full rounded border px-2 py-1"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </label>
            <label className="block">
              手机号（可选）
              <input
                className="mt-1 w-full rounded border px-2 py-1"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
            </label>
            <label className="block">
              忌口
              <input
                className="mt-1 w-full rounded border px-2 py-1"
                value={dietary}
                onChange={(e) => setDietary(e.target.value)}
              />
            </label>
            <label className="block">
              口味
              <input
                className="mt-1 w-full rounded border px-2 py-1"
                value={taste}
                onChange={(e) => setTaste(e.target.value)}
              />
            </label>
            <label className="block">
              默认预算（元）
              <input
                className="mt-1 w-full rounded border px-2 py-1"
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
              />
            </label>
            <div className="flex items-center gap-3">
              <button type="submit" className="rounded bg-neutral-900 px-3 py-2 text-white">
                保存资料
              </button>
              {savedHint ? (
                <span role="status" className="text-emerald-700">
                  {savedHint}
                </span>
              ) : null}
            </div>
          </form>

          <section className="rounded-xl border border-neutral-200 bg-white p-4 text-sm">
            <h2 className="font-medium">常去的人</h2>
            <ul className="mt-2 space-y-2">
              {companions.map((item, index) => (
                <li key={item.id ?? `${item.label}-${index}`} className="flex items-center justify-between gap-2">
                  <span>
                    {item.label}
                    {item.dietary ? `（${item.dietary}）` : ""}
                  </span>
                  <button
                    type="button"
                    className="text-red-600 underline"
                    onClick={() => void removeCompanion(item.id, index)}
                  >
                    删除
                  </button>
                </li>
              ))}
            </ul>
            <form className="mt-3 flex flex-wrap gap-2" onSubmit={addCompanion}>
              <input
                className="rounded border px-2 py-1"
                placeholder="称呼"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
              />
              <input
                className="rounded border px-2 py-1"
                placeholder="忌口"
                value={newDietary}
                onChange={(e) => setNewDietary(e.target.value)}
              />
              <button type="submit" className="rounded border border-neutral-400 px-3 py-1">
                添加
              </button>
            </form>
          </section>
        </>
      )}

      <section className="rounded-xl border border-neutral-200 bg-white p-4 text-sm">
        <h2 className="font-medium">记住的事</h2>
        {profile.memories.length === 0 ? (
          <p className="mt-2 text-neutral-500">还没有。聊天里出现新偏好时，我会先问你要不要记住。</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {profile.memories.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-2">
                <span>{item.content}</span>
                <button type="button" className="text-red-600 underline" onClick={() => void removeMemory(item.id)}>
                  删除
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
