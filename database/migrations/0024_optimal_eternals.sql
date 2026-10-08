CREATE TYPE "public"."assistant_plan_status" AS ENUM('draft', 'pending_confirm', 'arranged', 'partial_failed', 'cancelled');--> statement-breakpoint
CREATE TABLE "assistant_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trace_id" text NOT NULL,
	"client_id" uuid,
	"requirements" jsonb NOT NULL,
	"options" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"selected_index" integer,
	"selected_option" jsonb,
	"reservation_id" uuid,
	"reservation_confirm_url" text,
	"ticket_order_id" uuid,
	"ticket_confirm_url" text,
	"status" "assistant_plan_status" DEFAULT 'draft' NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "reservations" ADD COLUMN "pending_action" text;--> statement-breakpoint
ALTER TABLE "reservations" ADD COLUMN "action_token_hash" text;--> statement-breakpoint
ALTER TABLE "assistant_plans" ADD CONSTRAINT "assistant_plans_client_id_external_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."external_clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_plans" ADD CONSTRAINT "assistant_plans_reservation_id_reservations_id_fk" FOREIGN KEY ("reservation_id") REFERENCES "public"."reservations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_plans" ADD CONSTRAINT "assistant_plans_ticket_order_id_ticket_orders_id_fk" FOREIGN KEY ("ticket_order_id") REFERENCES "public"."ticket_orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assistant_plans_trace_id_idx" ON "assistant_plans" USING btree ("trace_id");--> statement-breakpoint
CREATE INDEX "assistant_plans_created_at_idx" ON "assistant_plans" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_action_token_hash_unique" UNIQUE("action_token_hash");