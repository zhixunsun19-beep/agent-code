import { CinemaHomeClient } from "../../../components/CinemaHomeClient";

export default async function CinemaHomePage({
  params,
}: {
  params: Promise<{ cinemaId: string }>;
}) {
  const { cinemaId } = await params;
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-4 px-4 py-8">
      <CinemaHomeClient cinemaId={cinemaId} />
    </main>
  );
}
