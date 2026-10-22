import { CodeErrorView, type CodeErrorKind } from "@/components/CodeErrorView";

/** 服务端请求后端用的地址；没配就走本机 4000 */
const API_BASE_URL = process.env.API_BASE_URL ?? "http://localhost:4000";

type LandingPageProps = {
  params: Promise<{ codeId: string }>;
};

type ResolvedCode = {
  code: string;
  agent: { id: string; name: string };
  restaurant: { name: string };
  table: { label: string } | null;
};

export default async function LandingPage({ params }: LandingPageProps) {
  const { codeId } = await params;

  let code: ResolvedCode | null = null;
  let errorKind: CodeErrorKind = "unavailable";

  try {
    const response = await fetch(`${API_BASE_URL}/api/codes/${encodeURIComponent(codeId)}`, {
      cache: "no-store",
    });

    if (response.status === 200) {
      code = (await response.json()) as ResolvedCode;
    } else if (response.status === 410) {
      errorKind = "disabled";
    } else if (response.status === 404) {
      errorKind = "invalid";
    }
  } catch {
    // 连不上后端也走 unavailable，不抛错、不白屏
  }

  if (!code) {
    return <CodeErrorView kind={errorKind} />;
  }

  const tableLabel = code.table?.label ?? null;

  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col gap-3 px-6 py-16">
      <h1 className="text-2xl font-semibold text-zinc-900">{code.restaurant.name}</h1>
      {tableLabel ? <p className="text-sm text-zinc-600">{tableLabel} 号桌</p> : null}
      <p className="text-sm text-zinc-600">
        点餐已经收进归档演示。这个码还有效，稍后会直接进入聊天（带着这家店）。
      </p>
    </main>
  );
}
