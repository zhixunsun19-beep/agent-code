ALTER TABLE "cinemas" ADD COLUMN "trailer_minutes" integer DEFAULT 15 NOT NULL;--> statement-breakpoint
ALTER TABLE "cinemas" ADD COLUMN "cleanup_minutes" integer DEFAULT 15 NOT NULL;--> statement-breakpoint
ALTER TABLE "halls" ADD COLUMN "supported_formats" text[] DEFAULT '{"2D","3D"}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "showtimes" ADD COLUMN "language" text DEFAULT 'mandarin' NOT NULL;--> statement-breakpoint
ALTER TABLE "showtimes" ADD COLUMN "format" text DEFAULT '2D' NOT NULL;--> statement-breakpoint
ALTER TABLE "cinemas" ADD CONSTRAINT "cinemas_trailer_minutes_check" CHECK ("cinemas"."trailer_minutes" >= 0);--> statement-breakpoint
ALTER TABLE "cinemas" ADD CONSTRAINT "cinemas_cleanup_minutes_check" CHECK ("cinemas"."cleanup_minutes" >= 0);--> statement-breakpoint
ALTER TABLE "showtimes" ADD CONSTRAINT "showtimes_language_check" CHECK ("showtimes"."language" in ('mandarin', 'original'));--> statement-breakpoint
ALTER TABLE "showtimes" ADD CONSTRAINT "showtimes_format_check" CHECK ("showtimes"."format" in ('2D', '3D', 'IMAX'));