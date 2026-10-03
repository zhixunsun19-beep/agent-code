ALTER TYPE "public"."tool_call_status" ADD VALUE 'rejected_rule';--> statement-breakpoint
ALTER TABLE "tool_calls" ADD COLUMN "output" jsonb;