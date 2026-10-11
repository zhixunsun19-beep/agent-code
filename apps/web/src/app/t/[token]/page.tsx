import { TicketConfirmClient, type TicketView } from "../../../components/TicketConfirmClient";
import { ticketLoadError } from "../../../lib/confirm-format";

type PageProps = {
  params: Promise<{ token: string }>;
};

export const dynamic = "force-dynamic";

const apiBaseUrl = process.env.API_BASE_URL ?? "http://localhost:4000";

/** 服务端先取一次数据：打开链接就能看到影院、影片、场次，不依赖前端再请求 */
async function loadInitial(token: string): Promise<{ data: TicketView | null; error: string | null }> {
  try {
    const response = await fetch(`${apiBaseUrl}/api/tickets/confirm/${encodeURIComponent(token)}`, {
      cache: "no-store",
    });
    if (!response.ok) return { data: null, error: ticketLoadError(response.status) };
    return { data: (await response.json()) as TicketView, error: null };
  } catch {
    // 服务端取不到就交给浏览器再试
    return { data: null, error: null };
  }
}

export default async function TicketConfirmPage({ params }: PageProps) {
  const { token } = await params;
  const initial = await loadInitial(token);
  return <TicketConfirmClient token={token} initialData={initial.data} initialError={initial.error} />;
}
