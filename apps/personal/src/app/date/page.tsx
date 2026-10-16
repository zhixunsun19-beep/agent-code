import { PersonalChatClient } from "../../components/PersonalChatClient";

export default function OldDateDemoPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-4 px-4 py-8">
      <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
        这是 Phase 7 约会 / 点餐买票「旧演示」，已降级，不再作为主路径。
        <a className="ml-2 underline" href="/">
          回连接优先：只聊商场
        </a>
      </div>
      <PersonalChatClient />
    </main>
  );
}
