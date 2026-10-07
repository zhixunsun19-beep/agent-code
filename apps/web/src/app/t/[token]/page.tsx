import { TicketConfirmClient } from "../../../components/TicketConfirmClient";

type PageProps = {
  params: Promise<{ token: string }>;
};

export default async function TicketConfirmPage({ params }: PageProps) {
  const { token } = await params;
  return <TicketConfirmClient token={token} />;
}
