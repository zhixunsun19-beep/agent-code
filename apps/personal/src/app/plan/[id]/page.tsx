import { PersonalPlanClient } from "../../../components/PersonalPlanClient";

type PageProps = {
  params: Promise<{ id: string }>;
};

export default async function PersonalPlanPage({ params }: PageProps) {
  const { id } = await params;
  return <PersonalPlanClient planId={id} />;
}
