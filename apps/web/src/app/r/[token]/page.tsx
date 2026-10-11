import {
  ReservationConfirmClient,
  type ReservationView,
} from "../../../components/ReservationConfirmClient";
import { reservationLoadError } from "../../../lib/confirm-format";

type PageProps = {
  params: Promise<{ token: string }>;
};

export const dynamic = "force-dynamic";

const apiBaseUrl = process.env.API_BASE_URL ?? "http://localhost:4000";

async function loadInitial(
  token: string,
): Promise<{ data: ReservationView | null; error: string | null }> {
  try {
    const response = await fetch(
      `${apiBaseUrl}/api/reservations/confirm/${encodeURIComponent(token)}`,
      { cache: "no-store" },
    );
    if (!response.ok) return { data: null, error: reservationLoadError(response.status) };
    return { data: (await response.json()) as ReservationView, error: null };
  } catch {
    return { data: null, error: null };
  }
}

export default async function ReservationConfirmPage({ params }: PageProps) {
  const { token } = await params;
  const initial = await loadInitial(token);
  return (
    <ReservationConfirmClient token={token} initialData={initial.data} initialError={initial.error} />
  );
}
