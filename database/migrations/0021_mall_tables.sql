CREATE TABLE "malls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"address" text NOT NULL,
	"opening_hours" jsonb,
	"description" text DEFAULT '' NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"walking_config" jsonb DEFAULT '{"same_floor_minutes":3,"per_floor_minutes":2}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agents" DROP CONSTRAINT "agents_business_type_check";--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "mall_id" uuid;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "floor" integer;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "unit_number" text;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "tags" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "discoverable_in_mall" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "cinemas" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_mall_id_malls_id_fk" FOREIGN KEY ("mall_id") REFERENCES "public"."malls"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- 用 ::text 比较 'mall'：drizzle 常把多条迁移放同一事务，ADD VALUE 未提交前不能当 enum 字面量用
ALTER TABLE "agents" ADD CONSTRAINT "agents_business_type_check" CHECK ((
        ("agents"."kind" = 'table' AND "agents"."business_type" IS NULL AND "agents"."cinema_id" IS NULL AND "agents"."restaurant_id" IS NOT NULL AND "agents"."mall_id" IS NULL)
        OR ("agents"."kind" = 'venue' AND "agents"."business_type" = 'restaurant' AND "agents"."restaurant_id" IS NOT NULL AND "agents"."cinema_id" IS NULL)
        OR ("agents"."kind" = 'venue' AND "agents"."business_type" = 'cinema' AND "agents"."cinema_id" IS NOT NULL AND "agents"."restaurant_id" IS NULL)
        OR ("agents"."kind" = 'venue' AND "agents"."business_type"::text = 'mall' AND "agents"."mall_id" IS NOT NULL AND "agents"."restaurant_id" IS NULL AND "agents"."cinema_id" IS NULL)
      ));
