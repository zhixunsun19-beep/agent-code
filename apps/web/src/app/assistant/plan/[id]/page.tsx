import { AssistantPlanClient } from "../../../../components/AssistantPlanClient";

type PageProps = {
  params: Promise<{ id: string }>;
};

export default async function AssistantPlanPage({ params }: PageProps) {
  const { id } = await params;
  return <AssistantPlanClient planId={id} />;
}
