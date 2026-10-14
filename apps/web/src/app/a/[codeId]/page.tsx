import { CodeErrorView, type CodeErrorKind } from "@/components/CodeErrorView";
import { LandingView, type ResolvedCode, type StoreDisplay } from "@/components/LandingView";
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

  // C24a：店铺电话 / 头图来自菜单接口（只在服务端查一次；查不到就不显示，不影响页面）
  let store: StoreDisplay | null = null;

  try {
    const menuResponse = await fetch(
      `${API_BASE_URL}/api/codes/${encodeURIComponent(codeId)}/menu`,
      { cache: "no-store" },
    );

    if (menuResponse.status === 200) {
      const menu = (await menuResponse.json()) as {
        restaurant?: { phone?: string | null; coverImage?: string | null };
      };
      store = {
        phone: typeof menu.restaurant?.phone === "string" ? menu.restaurant.phone : null,
        coverImage:
          typeof menu.restaurant?.coverImage === "string" ? menu.restaurant.coverImage : null,
      };
    }
  } catch {
    // 拿不到展示信息就用渐变底色、不显示电话
  }

  return (
    <>
      <LandingView code={code} store={store} />
      <SessionStarter codeId={codeId} />
    </>
  );
}
