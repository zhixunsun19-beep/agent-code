CREATE TYPE "public"."staff_request_status" AS ENUM('open', 'closed');--> statement-breakpoint
CREATE TYPE "public"."staff_request_type" AS ENUM('call_staff');--> statement-breakpoint
ALTER TYPE "public"."order_status" ADD VALUE 'preparing';--> statement-breakpoint
ALTER TYPE "public"."order_status" ADD VALUE 'ready';--> statement-breakpoint
ALTER TYPE "public"."order_status" ADD VALUE 'served';--> statement-breakpoint
CREATE TABLE "staff_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"table_id" uuid,
	"type" "staff_request_type" DEFAULT 'call_staff' NOT NULL,
	"status" "staff_request_status" DEFAULT 'open' NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "staff_requests" ADD CONSTRAINT "staff_requests_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_requests" ADD CONSTRAINT "staff_requests_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_requests" ADD CONSTRAINT "staff_requests_table_id_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."tables"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "staff_requests_status_created_at_idx" ON "staff_requests" USING btree ("status","created_at");