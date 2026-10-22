-- C34e：pgvector + 按顾客隔离的逛店记忆表（512 维）
CREATE EXTENSION IF NOT EXISTS vector;
--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."visitor_memory_kind" AS ENUM('shop_visit', 'preference', 'last_topic');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE TABLE "visitor_memory" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"visitor_id" text NOT NULL,
	"mall_agent_id" uuid NOT NULL,
	"kind" "visitor_memory_kind" NOT NULL,
	"shop_id" uuid,
	"summary" text NOT NULL,
	"content_hash" text NOT NULL,
	"embedding" vector(512) NOT NULL,
	"embedding_model" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "visitor_memory_kind_check" CHECK ("visitor_memory"."kind" IN ('shop_visit', 'preference', 'last_topic')),
	CONSTRAINT "visitor_memory_summary_len_check" CHECK (char_length("visitor_memory"."summary") <= 200)
);
--> statement-breakpoint
ALTER TABLE "visitor_memory" ADD CONSTRAINT "visitor_memory_scope_uidx" UNIQUE NULLS NOT DISTINCT ("visitor_id", "mall_agent_id", "kind", "shop_id");
--> statement-breakpoint
CREATE INDEX "visitor_memory_embedding_hnsw_idx" ON "visitor_memory" USING hnsw ("embedding" vector_cosine_ops) WITH (m = 16, ef_construction = 200);
--> statement-breakpoint
CREATE INDEX "visitor_memory_visitor_mall_updated_idx" ON "visitor_memory" USING btree ("visitor_id", "mall_agent_id", "updated_at" DESC);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION visitor_memory_set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS visitor_memory_updated_at ON visitor_memory;
--> statement-breakpoint
CREATE TRIGGER visitor_memory_updated_at
BEFORE UPDATE ON visitor_memory
FOR EACH ROW
EXECUTE FUNCTION visitor_memory_set_updated_at();
