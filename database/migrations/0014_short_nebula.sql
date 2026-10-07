CREATE TABLE "cinemas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"address" text NOT NULL,
	"opening_hours" jsonb,
	"is_open" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "films" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"duration_minutes" integer NOT NULL,
	"genre_tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"synopsis" text DEFAULT '' NOT NULL,
	"rating_note" text DEFAULT '' NOT NULL,
	"is_showing" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "films_duration_minutes_check" CHECK ("films"."duration_minutes" > 0)
);
--> statement-breakpoint
CREATE TABLE "halls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cinema_id" uuid NOT NULL,
	"name" text NOT NULL,
	"row_count" integer NOT NULL,
	"seats_per_row" integer NOT NULL,
	"blocked_seats" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "halls_cinema_id_name_key" UNIQUE("cinema_id","name"),
	CONSTRAINT "halls_row_count_check" CHECK ("halls"."row_count" > 0),
	CONSTRAINT "halls_seats_per_row_check" CHECK ("halls"."seats_per_row" > 0)
);
--> statement-breakpoint
CREATE TABLE "showtimes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"film_id" uuid NOT NULL,
	"hall_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"price_cents" integer NOT NULL,
	"is_on_sale" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "showtimes_price_cents_check" CHECK ("showtimes"."price_cents" >= 0)
);
--> statement-breakpoint
ALTER TABLE "agents" DROP CONSTRAINT "agents_business_type_check";--> statement-breakpoint
ALTER TABLE "agents" ALTER COLUMN "restaurant_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "cinema_id" uuid;--> statement-breakpoint
ALTER TABLE "cinemas" ADD CONSTRAINT "cinemas_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "halls" ADD CONSTRAINT "halls_cinema_id_cinemas_id_fk" FOREIGN KEY ("cinema_id") REFERENCES "public"."cinemas"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "showtimes" ADD CONSTRAINT "showtimes_film_id_films_id_fk" FOREIGN KEY ("film_id") REFERENCES "public"."films"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "showtimes" ADD CONSTRAINT "showtimes_hall_id_halls_id_fk" FOREIGN KEY ("hall_id") REFERENCES "public"."halls"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "showtimes_starts_at_idx" ON "showtimes" USING btree ("starts_at");--> statement-breakpoint
CREATE INDEX "showtimes_film_id_idx" ON "showtimes" USING btree ("film_id");--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_cinema_id_cinemas_id_fk" FOREIGN KEY ("cinema_id") REFERENCES "public"."cinemas"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_business_type_check" CHECK ((
        ("agents"."kind" = 'table' AND "agents"."business_type" IS NULL AND "agents"."cinema_id" IS NULL AND "agents"."restaurant_id" IS NOT NULL)
        OR ("agents"."kind" = 'venue' AND "agents"."business_type" = 'restaurant' AND "agents"."restaurant_id" IS NOT NULL AND "agents"."cinema_id" IS NULL)
        OR ("agents"."kind" = 'venue' AND "agents"."business_type" = 'cinema' AND "agents"."cinema_id" IS NOT NULL AND "agents"."restaurant_id" IS NULL)
      ));