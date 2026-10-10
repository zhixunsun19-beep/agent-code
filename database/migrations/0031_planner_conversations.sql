-- 规划对话持久化：重启服务、刷新页面后「行 / 选方案 N」仍能接上上一轮方案
CREATE TABLE IF NOT EXISTS "planner_conversations" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" uuid,
	"state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"messages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "planner_conversations" ADD CONSTRAINT "planner_conversations_client_id_external_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."external_clients"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "planner_conversations_client_updated_idx" ON "planner_conversations" USING btree ("client_id","updated_at");
