ALTER TABLE "ticket_orders" ADD COLUMN "pending_action" text;--> statement-breakpoint
ALTER TABLE "ticket_orders" ADD COLUMN "action_token_hash" text;--> statement-breakpoint
ALTER TABLE "ticket_orders" ADD COLUMN "exchange_to_order_id" uuid;--> statement-breakpoint
ALTER TABLE "ticket_orders" ADD CONSTRAINT "ticket_orders_action_token_hash_unique" UNIQUE("action_token_hash");