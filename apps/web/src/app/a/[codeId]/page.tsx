import { redirect } from "next/navigation";

import { CodeErrorView, type CodeErrorKind } from "@/components/CodeErrorView";

/** 服务端请求后端用的地址；没配就走本机 4000 */
const API_BASE_URL = process.env.API_BASE_URL ?? "http://localhost:4000";
const CHAT_WEB_BASE_URL = (process.env.CHAT_WEB_BASE_URL ?? "http://localhost:3003").replace(
  /\/$/,
  "",
);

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

  redirect(`${CHAT_WEB_BASE_URL}/chat?agent=${encodeURIComponent(code.agent.id)}`);
}
