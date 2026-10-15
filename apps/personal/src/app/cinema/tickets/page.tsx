import { MyTicketsClient } from "../../../components/MyTicketsClient";

export default function MyTicketsPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-4 px-4 py-8">
      <MyTicketsClient />
    </main>
  );
}