import { PersonalChatClient } from "../components/PersonalChatClient";

export default function PersonalHomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-4 px-4 py-8">
      <PersonalChatClient />
    </main>
  );
}
