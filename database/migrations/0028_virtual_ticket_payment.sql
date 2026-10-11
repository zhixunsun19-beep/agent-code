ALTER TABLE "ticket_orders" ADD COLUMN "payment_status" text DEFAULT 'unpaid' NOT NULL;
--> statement-breakpoint
ALTER TABLE "ticket_orders" ADD COLUMN "payment_idempotency_key" text;
--> statement-breakpoint
ALTER TABLE "ticket_orders" ADD COLUMN "paid_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "ticket_orders" ADD CONSTRAINT "ticket_orders_payment_status_check" CHECK ("ticket_orders"."payment_status" in ('unpaid', 'paid_virtual'));
--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_orders_payment_idempotency_uidx" ON "ticket_orders" USING btree ("payment_idempotency_key");
--> statement-breakpoint
ALTER TABLE "personal_payment_drafts" ADD COLUMN "ticket_order_id" uuid;
--> statement-breakpoint
ALTER TABLE "personal_payment_drafts" ADD COLUMN "cinema_agent_id" text;
