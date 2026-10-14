"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

import {
  clearStoredToken,
  formatYuan,
  readStoredToken,
  writeStoredToken,
} from "../lib/orders";

type Stats = {
  range: "today" | "7d";
  from_ymd: string;
  to_ymd: string;
  session_count: number;
  interaction_rate: number | null;
  recommend_usage_rate: number | null;
  recommend_order_rate: number | null;
  targets: {
    interaction_rate: number;
    recommend_usage_rate: number;
    recommend_order_rate: number;
  };
  submitted_order_count: number;
  revenue_cents: number;
  avg_ticket_cents: number | null;
  staff_request_count: number;
  top_items: Array<{ name: string; quantity: number }>;
  /** C24e：今天（北京时间）营业看板；老接口没有时不显示卡片 */
  today_revenue_cents?: number;
  today_order_count?: number;
  pending_staff_count?: number;
  top5_items?: Array<{ name: string; quantity: number }>;
};

/** C24e：看板 30 秒自动刷新 */
export const STATS_POLL_MS = 30_000;

/** C24e：4 张数字卡片（不加图表库） */
function TodayCards({ stats }: { stats: Stats }) {
  if (stats.today_revenue_cents === undefined) return null;
  const top = stats.top5_items ?? [];
  return (
    <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="今日营业看板">
      <div className="rounded border border-zinc-700 p-4" data-testid="card-revenue">
        <p className="text-xs text-zinc-400">今日营业额</p>
        <p className="mt-1 text-2xl font-semibold text-zinc-50">{formatYuan(stats.today_revenue_cents)} 元</p>
        <p className="mt-1 text-xs text-zinc-500">只算已接单</p>
      </div>
      <div className="rounded border border-zinc-700 p-4" data-testid="card-orders">
        <p className="text-xs text-zinc-400">今日订单数</p>
        <p className="mt-1 text-2xl font-semibold text-zinc-50">{stats.today_order_count ?? 0}</p>
      </div>
      <div className="rounded border border-zinc-700 p-4" data-testid="card-pending">
        <p className="text-xs text-zinc-400">待店员确认</p>
        <p className="mt-1 text-2xl font-semibold text-amber-300">{stats.pending_staff_count ?? 0}</p>
      </div>
      <div className="rounded border border-zinc-700 p-4" data-testid="card-top5">
        <p className="text-xs text-zinc-400">今日热销前 5</p>
        {top.length === 0 ? (
          <p className="mt-1 text-sm text-zinc-500">暂无</p>
        ) : (
          <ol className="mt-1 space-y-0.5 text-sm text-zinc-100">
            {top.map((item, index) => (
              <li key={item.name}>
                {index + 1}. {item.name} × {item.quantity}
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

function formatRate(value: number | null): string {
  if (value === null) {
    return "—";
  }
  return `${(value * 100).toFixed(1)}%`;
}

function TargetChip({
  label,
  value,
  target,
}: {
  label: string;
  value: number | null;
  target: number;
}) {
  const met = value !== null && value >= target;
  return (
    <div
      className={`rounded border px-3 py-2 text-sm ${
        met ? "border-emerald-700 text-emerald-300" : "border-zinc-700 text-zinc-400"
      }`}
    >
      <p className="font-medium">
        {label} {formatRate(value)} / 目标 {(target * 100).toFixed(0)}%
      </p>
    </div>
  );
}

export function StatsBoard() {
  const [tokenInput, setTokenInput] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [authNeeded, setAuthNeeded] = useState(true);
  const [range, setRange] = useState<"today" | "7d">("today");
  const [stats, setStats] = useState<Stats | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    const stored = readStoredToken();
    if (stored) {
      setToken(stored);
      setAuthNeeded(false);
    }
  }, []);

  const load = useCallback(
    async (currentToken: string, nextRange: "today" | "7d") => {
      try {
        const response = await fetch(`/api/admin/stats?range=${nextRange}`, {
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
          setErrorMessage("加载数据失败");
          return;
        }

        const body = (await response.json()) as { stats: Stats };
        setStats(body.stats);
        setErrorMessage(null);
      } catch {
        setErrorMessage("网络异常");
      }
    },
    [],
  );

  useEffect(() => {
    if (!token) {
      return;
    }
    void load(token, range);
    // C24e：30 秒自动刷新
    const timer = setInterval(() => {
      void load(token, range);
    }, STATS_POLL_MS);
    return () => clearInterval(timer);
  }, [token, range, load]);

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

  if (authNeeded || !token) {
    return (
      <main className="mx-auto flex min-h-[50vh] max-w-lg flex-col justify-center gap-6 px-6 py-10">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">数据</h1>
          <p className="mt-2 text-sm text-zinc-400">输入管理员口令后查看试点指标。</p>
        </div>
        <form onSubmit={handleSaveToken} className="flex flex-col gap-3">
          <label className="text-sm text-zinc-300" htmlFor="admin-token-stats">
            管理员口令
          </label>
          <input
            id="admin-token-stats"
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
    <main className="mx-auto min-h-screen max-w-4xl px-6 py-8">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">数据</h1>
          <p className="mt-1 text-sm text-zinc-400">按北京时间（UTC+8）切日</p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setRange("today")}
            className={`rounded px-3 py-1.5 text-sm ${
              range === "today" ? "bg-zinc-100 text-zinc-900" : "text-zinc-300"
            }`}
          >
            今天
          </button>
          <button
            type="button"
            onClick={() => setRange("7d")}
            className={`rounded px-3 py-1.5 text-sm ${
              range === "7d" ? "bg-zinc-100 text-zinc-900" : "text-zinc-300"
            }`}
          >
            最近 7 天
          </button>
        </div>
      </header>

      {errorMessage ? <p className="mb-4 text-sm text-rose-400">{errorMessage}</p> : null}

      {stats ? (
        <>
          <TodayCards stats={stats} />
          <div className="mb-4 grid gap-3 sm:grid-cols-3">
            <TargetChip
              label="互动率"
              value={stats.interaction_rate}
              target={stats.targets.interaction_rate}
            />
            <TargetChip
              label="推荐使用率"
              value={stats.recommend_usage_rate}
              target={stats.targets.recommend_usage_rate}
            />
            <TargetChip
              label="推荐成单率"
              value={stats.recommend_order_rate}
              target={stats.targets.recommend_order_rate}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Metric
              title="扫码会话数"
              value={String(stats.session_count)}
              hint="范围内创建的 sessions 条数"
            />
            <Metric
              title="互动率"
              value={formatRate(stats.interaction_rate)}
              hint="有 ≥1 条顾客消息的会话 ÷ 会话数"
            />
            <Metric
              title="推荐使用率"
              value={formatRate(stats.recommend_usage_rate)}
              hint="调过 recommend_items 的会话 ÷ 有互动的会话"
            />
            <Metric
              title="推荐成单率"
              value={formatRate(stats.recommend_order_rate)}
              hint="调过推荐且有已提交订单的会话 ÷ 调过推荐的会话"
            />
            <Metric
              title="已提交订单数"
              value={String(stats.submitted_order_count)}
              hint="submitted / preparing / ready / served"
            />
            <Metric
              title="营业额"
              value={`${formatYuan(stats.revenue_cents)} 元`}
              hint="上述订单合计；草稿/仅确认/取消不计"
            />
            <Metric
              title="客单价"
              value={
                stats.avg_ticket_cents === null ? "—" : `${formatYuan(Math.round(stats.avg_ticket_cents))} 元`
              }
              hint="营业额 ÷ 已提交订单数"
            />
            <Metric
              title="呼叫服务员次数"
              value={String(stats.staff_request_count)}
              hint="范围内 staff_requests 条数"
            />
          </div>

          <section className="mt-8">
            <h2 className="mb-3 text-lg font-medium text-zinc-100">热销前 5</h2>
            <table className="w-full text-left text-sm text-zinc-200">
              <thead className="border-b border-zinc-800 text-zinc-400">
                <tr>
                  <th className="py-2">菜名</th>
                  <th className="py-2">份数</th>
                </tr>
              </thead>
              <tbody>
                {stats.top_items.length === 0 ? (
                  <tr>
                    <td className="py-3 text-zinc-500" colSpan={2}>
                      暂无数据
                    </td>
                  </tr>
                ) : (
                  stats.top_items.map((item) => (
                    <tr key={item.name} className="border-b border-zinc-900">
                      <td className="py-2">{item.name}</td>
                      <td className="py-2">{item.quantity}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </section>
        </>
      ) : null}
    </main>
  );
}

function Metric({ title, value, hint }: { title: string; value: string; hint: string }) {
  return (
    <div className="rounded border border-zinc-800 px-4 py-3">
      <p className="text-xs text-zinc-400">{title}</p>
      <p className="mt-1 text-2xl font-semibold text-zinc-50">{value}</p>
      <p className="mt-2 text-xs text-zinc-500">{hint}</p>
    </div>
  );
}
