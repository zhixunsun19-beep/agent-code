import { ShowtimeSeatClient } from "../../../../components/ShowtimeSeatClient";

type PageProps = { params: Promise<{ showtimeId: string }> };

export default async function ShowtimeSeatPage({ params }: PageProps) {
  const { showtimeId } = await params;
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-4 px-4 py-8">
      <ShowtimeSeatClient showtimeId={showtimeId} />
    </main>
  );
}