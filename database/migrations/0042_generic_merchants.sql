-- C27b：通用薄模板店家表 + agents.generic_merchant_id；更新 business_type 约束
CREATE TABLE "generic_merchants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"address" text DEFAULT '' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"external_url" text,
	"opening_hours" jsonb,
	"is_open" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "generic_merchants" ADD CONSTRAINT "generic_merchants_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "agents" DROP CONSTRAINT "agents_business_type_check";
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "generic_merchant_id" uuid;
--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_generic_merchant_id_generic_merchants_id_fk" FOREIGN KEY ("generic_merchant_id") REFERENCES "public"."generic_merchants"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
-- 用 ::text 比较 'generic'/'mall'：ADD VALUE 未提交前不能当 enum 字面量用
ALTER TABLE "agents" ADD CONSTRAINT "agents_business_type_check" CHECK ((
        ("agents"."kind" = 'table' AND "agents"."business_type" IS NULL AND "agents"."cinema_id" IS NULL AND "agents"."restaurant_id" IS NOT NULL AND "agents"."mall_id" IS NULL AND "agents"."generic_merchant_id" IS NULL)
        OR ("agents"."kind" = 'venue' AND "agents"."business_type" = 'restaurant' AND "agents"."restaurant_id" IS NOT NULL AND "agents"."cinema_id" IS NULL AND "agents"."generic_merchant_id" IS NULL)
        OR ("agents"."kind" = 'venue' AND "agents"."business_type" = 'cinema' AND "agents"."cinema_id" IS NOT NULL AND "agents"."restaurant_id" IS NULL AND "agents"."generic_merchant_id" IS NULL)
        OR ("agents"."kind" = 'venue' AND "agents"."business_type"::text = 'mall' AND "agents"."mall_id" IS NOT NULL AND "agents"."restaurant_id" IS NULL AND "agents"."cinema_id" IS NULL AND "agents"."generic_merchant_id" IS NULL)
        OR ("agents"."kind" = 'venue' AND "agents"."business_type"::text = 'generic' AND "agents"."generic_merchant_id" IS NOT NULL AND "agents"."restaurant_id" IS NULL AND "agents"."cinema_id" IS NULL)
      ));
