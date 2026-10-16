import { MerchantCardClient } from "../../../components/MerchantCardClient";

export default async function MerchantPage({
  params,
}: {
  params: Promise<{ agentId: string }>;
}) {
  const { agentId } = await params;
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col gap-4 px-4 py-8">
      <MerchantCardClient agentId={agentId} />
    </main>
  );
}
