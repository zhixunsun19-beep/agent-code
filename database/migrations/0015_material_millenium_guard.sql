CREATE TYPE "public"."ticket_order_status" AS ENUM('pending_confirm', 'issued', 'cancelled', 'expired');--> statement-breakpoint
CREATE TABLE "ticket_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cinema_id" uuid NOT NULL,
	"showtime_id" uuid NOT NULL,
	"seats" text[] NOT NULL,
	"seat_count" integer NOT NULL,
	"total_cents" integer NOT NULL,
	"contact_name" text NOT NULL,
	"contact_phone" text NOT NULL,
	"status" "ticket_order_status" DEFAULT 'pending_confirm' NOT NULL,
	"confirm_token_hash" text NOT NULL,
	"source_client_id" uuid,
	"pickup_code" text,
	"confirmed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"expired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_orders_confirm_token_hash_unique" UNIQUE("confirm_token_hash"),
	CONSTRAINT "ticket_orders_seat_count_check" CHECK ("ticket_orders"."seat_count" between 1 and 6),
	CONSTRAINT "ticket_orders_total_cents_check" CHECK ("ticket_orders"."total_cents" >= 0),
	CONSTRAINT "ticket_orders_pickup_code_check" CHECK ("ticket_orders"."pickup_code" IS NULL OR "ticket_orders"."pickup_code" ~ '^[0-9]{6}$')
);
--> statement-breakpoint
ALTER TABLE "ticket_orders" ADD CONSTRAINT "ticket_orders_cinema_id_cinemas_id_fk" FOREIGN KEY ("cinema_id") REFERENCES "public"."cinemas"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_orders" ADD CONSTRAINT "ticket_orders_showtime_id_showtimes_id_fk" FOREIGN KEY ("showtime_id") REFERENCES "public"."showtimes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_orders" ADD CONSTRAINT "ticket_orders_source_client_id_external_clients_id_fk" FOREIGN KEY ("source_client_id") REFERENCES "public"."external_clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ticket_orders_showtime_status_idx" ON "ticket_orders" USING btree ("showtime_id","status");--> statement-breakpoint
CREATE INDEX "ticket_orders_cinema_created_at_idx" ON "ticket_orders" USING btree ("cinema_id","created_at");