const personalWeb = process.env.PERSONAL_WEB_BASE_URL ?? "http://localhost:3002";

export default function AssistantPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col gap-4 px-4 py-16">
      <h1 className="text-2xl font-semibold text-neutral-900">这里不再聊天了</h1>
      <p className="text-neutral-700">
        商场配的私人助理已经停用。请改用至洵自己的个人 Agent，它在商家系统外面。
      </p>
      <a className="text-lg underline" href={personalWeb}>
        打开个人 Agent（{personalWeb}）
      </a>
    </main>
  );
}
