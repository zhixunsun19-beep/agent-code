ALTER TYPE "public"."order_status" ADD VALUE 'submitted';--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "submitted_at" timestamp with time zone;