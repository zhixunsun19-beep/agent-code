/**
 * 改编自 vercel/chatbot 聊天页，已修改：匿名空会话，扫码可带上当前店。
 */
import { ChatClient } from "../../components/ChatClient";

export default async function ChatPage({
  searchParams,
}: {
  searchParams: Promise<{ agent?: string }>;
}) {
  const params = await searchParams;
  const agentId =
    typeof params.agent === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(params.agent)
      ? params.agent
      : null;
  return <ChatClient initialAgentId={agentId} />;
}
