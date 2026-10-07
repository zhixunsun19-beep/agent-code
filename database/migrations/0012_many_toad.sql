CREATE TYPE "public"."reservation_status" AS ENUM('pending_confirm', 'confirmed', 'cancelled', 'expired');--> statement-breakpoint
CREATE TABLE "reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"party_size" integer NOT NULL,
	"reserved_for" timestamp with time zone NOT NULL,
	"contact_name" text NOT NULL,
	"contact_phone" text NOT NULL,
	"note" text,
	"status" "reservation_status" DEFAULT 'pending_confirm' NOT NULL,
	"confirm_token_hash" text NOT NULL,
	"source_client_id" uuid,
	"confirmed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"expired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reservations_confirm_token_hash_unique" UNIQUE("confirm_token_hash"),
	CONSTRAINT "reservations_party_size_check" CHECK ("reservations"."party_size" between 1 and 20),
	CONSTRAINT "reservations_note_len_check" CHECK ("reservations"."note" IS NULL OR char_length("reservations"."note") <= 100)
);
--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_source_client_id_external_clients_id_fk" FOREIGN KEY ("source_client_id") REFERENCES "public"."external_clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reservations_restaurant_reserved_for_idx" ON "reservations" USING btree ("restaurant_id","reserved_for");