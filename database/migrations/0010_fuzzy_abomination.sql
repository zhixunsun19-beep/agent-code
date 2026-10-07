CREATE TYPE "public"."agent_kind" AS ENUM('table', 'venue');--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "kind" "agent_kind" DEFAULT 'table' NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_kind_table_id_check" CHECK (("agents"."kind" = 'table' AND "agents"."table_id" IS NOT NULL) OR ("agents"."kind" = 'venue' AND "agents"."table_id" IS NULL));