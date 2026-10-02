import { CodeErrorView, type CodeErrorKind } from "@/components/CodeErrorView";
import { LandingView, type ResolvedCode } from "@/components/LandingView";
import { SessionStarter } from "@/components/SessionStarter";

/** 服务端请求后端用的地址；没配就走本机 4000 */
const API_BASE_URL = process.env.API_BASE_URL ?? "http://localhost:4000";

type LandingPageProps = {
  // Next 15 里 params 是 Promise，要 await
  params: Promise<{ codeId: string }>;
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
    // 其他状态码保持 unavailable
  } catch {
    // 连不上后端也走 unavailable，不抛错、不白屏
  }

  if (!code) {
    return <CodeErrorView kind={errorKind} />;
  }

  return (
    <>
      <LandingView code={code} />
      <SessionStarter codeId={codeId} />
    </>
  );
}
