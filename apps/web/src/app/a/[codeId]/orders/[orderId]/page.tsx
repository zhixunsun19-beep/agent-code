import { OrderStatusView } from "@/components/OrderStatusView";

type OrderStatusPageProps = {
  params: Promise<{ codeId: string; orderId: string }>;
};

/** C24c：顾客订单状态页（会话 id 在浏览器本地存储里，所以数据全在客户端拉） */
export default async function OrderStatusPage({ params }: OrderStatusPageProps) {
  const { codeId, orderId } = await params;
  return <OrderStatusView codeId={codeId} orderId={orderId} />;
}
