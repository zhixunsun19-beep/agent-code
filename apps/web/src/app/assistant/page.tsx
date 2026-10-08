import { AssistantChatClient } from "../../components/AssistantChatClient";

export default function AssistantPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-4 px-4 py-8">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold text-neutral-900">私人助理</h1>
        <p className="text-xs text-neutral-500">演示数据</p>
        <p className="text-sm text-neutral-600">
          说出你的约会需求，助理会去商场、餐厅、影院公开接口商量方案。确认订位和出票请在各家店自己的页面完成。
        </p>
      </header>
      <AssistantChatClient />
    </main>
  );
}
