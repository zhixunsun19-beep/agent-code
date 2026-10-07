ALTER TABLE "halls" ADD COLUMN "couple_pairs" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "halls" ADD COLUMN "accessible_seats" text[] DEFAULT '{}'::text[] NOT NULL;