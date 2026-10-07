import { ReservationConfirmClient } from "../../../components/ReservationConfirmClient";

type PageProps = {
  params: Promise<{ token: string }>;
};

export default async function ReservationConfirmPage({ params }: PageProps) {
  const { token } = await params;
  return <ReservationConfirmClient token={token} />;
}
