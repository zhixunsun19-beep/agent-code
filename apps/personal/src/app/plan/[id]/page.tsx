import { PersonalPlanClient } from "../../../components/PersonalPlanClient";

type PageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export const dynamic = "force-dynamic";

export default async function PersonalPlanPage({ params, searchParams }: PageProps) {
  const { id } = await params;
  const query = await searchParams;
  // 「给开发者看」只在明确打开开发模式时出现：环境变量 PERSONAL_DEV_TOOLS=1，或网址带 ?dev=1
  const devTools = process.env.PERSONAL_DEV_TOOLS === "1" || query.dev === "1";
  return <PersonalPlanClient planId={id} devTools={devTools} />;
}
