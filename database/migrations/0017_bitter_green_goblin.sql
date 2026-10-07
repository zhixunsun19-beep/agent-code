ALTER TYPE "public"."ticket_order_status" ADD VALUE 'refunded';--> statement-breakpoint
ALTER TABLE "cinemas" ADD COLUMN "pricing_config" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "cinemas" ADD COLUMN "stop_sale_minutes_before" integer DEFAULT 15 NOT NULL;--> statement-breakpoint
ALTER TABLE "cinemas" ADD COLUMN "refund_minutes_before" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_orders" ADD COLUMN "line_items" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_orders" ADD COLUMN "checked_in_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticket_orders" ADD COLUMN "checked_in_source" text;--> statement-breakpoint
ALTER TABLE "ticket_orders" ADD COLUMN "exchange_from_order_id" uuid;--> statement-breakpoint
ALTER TABLE "cinemas" ADD CONSTRAINT "cinemas_stop_sale_minutes_before_check" CHECK ("cinemas"."stop_sale_minutes_before" >= 0);--> statement-breakpoint
ALTER TABLE "cinemas" ADD CONSTRAINT "cinemas_refund_minutes_before_check" CHECK ("cinemas"."refund_minutes_before" >= 0);