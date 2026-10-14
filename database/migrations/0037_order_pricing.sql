-- C24d：税率 / 服务费率（万分之一）只在店铺一处配置；订单在确认那一刻冻结费率和三项金额。默认 0 → 老订单金额不变。
ALTER TABLE "restaurants" ADD COLUMN "tax_rate_bp" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "service_fee_bp" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "restaurants" ADD CONSTRAINT "restaurants_tax_rate_bp_check" CHECK ("restaurants"."tax_rate_bp" between 0 and 3000);
--> statement-breakpoint
ALTER TABLE "restaurants" ADD CONSTRAINT "restaurants_service_fee_bp_check" CHECK ("restaurants"."service_fee_bp" between 0 and 3000);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "items_subtotal_cents" integer;
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "tax_cents" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "service_fee_cents" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "tax_rate_bp" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "service_fee_bp" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_pricing_nonneg_check" CHECK (("orders"."items_subtotal_cents" IS NULL OR "orders"."items_subtotal_cents" >= 0) AND "orders"."tax_cents" >= 0 AND "orders"."service_fee_cents" >= 0 AND "orders"."tax_rate_bp" >= 0 AND "orders"."service_fee_bp" >= 0);
--> statement-breakpoint
UPDATE "orders" SET "items_subtotal_cents" = "total_cents" WHERE "items_subtotal_cents" IS NULL;
