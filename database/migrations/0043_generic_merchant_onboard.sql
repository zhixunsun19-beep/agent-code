-- C33a：薄店家自助开通 —— 常见问答、店铺类别、上架状态
ALTER TABLE "generic_merchants" ADD COLUMN "faq" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "generic_merchants" ADD COLUMN "category" text DEFAULT '其他' NOT NULL;
--> statement-breakpoint
ALTER TABLE "generic_merchants" ADD CONSTRAINT "generic_merchants_category_check" CHECK ("generic_merchants"."category" IN ('服装', '首饰', '茶饮', '美妆', '数码', '其他'));
--> statement-breakpoint
ALTER TABLE "generic_merchants" ADD COLUMN "is_published" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "generic_merchants" ADD COLUMN "published_at" timestamp with time zone;
--> statement-breakpoint
-- 已有的店（Phase 16–18 种子：服装 / 首饰）迁移时视为已上架，保证老行为不变
UPDATE "generic_merchants" SET "is_published" = true, "published_at" = now();
--> statement-breakpoint
UPDATE "generic_merchants" SET "category" = '服装' WHERE "id" = (SELECT "generic_merchant_id" FROM "agents" WHERE "name" = '示例服装 Agent' LIMIT 1);
--> statement-breakpoint
UPDATE "generic_merchants" SET "category" = '首饰' WHERE "id" = (SELECT "generic_merchant_id" FROM "agents" WHERE "name" = '示例首饰 Agent' LIMIT 1);
