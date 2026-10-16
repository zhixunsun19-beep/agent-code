-- C26a：店铺 Agent 头像。品类 / 图标 / Logo 三列；老数据按 business_type 回填品类。
ALTER TABLE "agents" ADD COLUMN "category" text DEFAULT '其他' NOT NULL;
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "avatar_icon" text;
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "avatar_url" text;
--> statement-breakpoint
UPDATE "agents" SET "category" = CASE "business_type"::text
  WHEN 'restaurant' THEN '餐厅'
  WHEN 'cinema' THEN '影院'
  WHEN 'mall' THEN '商场'
  ELSE '其他'
END;
--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_category_check" CHECK ("agents"."category" IN ('餐厅', '影院', '商场', '其他'));
--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_avatar_icon_check" CHECK ("agents"."avatar_icon" IS NULL OR "agents"."avatar_icon" IN ('餐厅', '影院', '商场', '其他'));
--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_avatar_url_length_check" CHECK ("agents"."avatar_url" IS NULL OR length("agents"."avatar_url") <= 400000);
