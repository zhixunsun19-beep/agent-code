import { PayClient } from "../../../components/PayClient";

type PageProps = { params: Promise<{ id: string }> };

export default async function PayPage({ params }: PageProps) {
  const { id } = await params;
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col gap-4 px-4 py-8">
      <PayClient draftId={id} />
    </main>
  );
}
