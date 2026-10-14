-- C24a/C24b：店铺电话、头图；菜品图、主色、发布开关；分类发布开关与供应时间。只加列/约束，老数据默认「已发布、全天供应、没图」。
ALTER TABLE "restaurants" ADD COLUMN "phone" text;
--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "cover_image" text;
--> statement-breakpoint
ALTER TABLE "restaurants" ADD CONSTRAINT "restaurants_cover_image_length_check" CHECK ("restaurants"."cover_image" IS NULL OR length("restaurants"."cover_image") <= 400000);
--> statement-breakpoint
ALTER TABLE "menu_items" ADD COLUMN "image" text;
--> statement-breakpoint
ALTER TABLE "menu_items" ADD COLUMN "image_color" text;
--> statement-breakpoint
ALTER TABLE "menu_items" ADD COLUMN "is_published" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_image_length_check" CHECK ("menu_items"."image" IS NULL OR length("menu_items"."image") <= 400000);
--> statement-breakpoint
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_image_color_check" CHECK ("menu_items"."image_color" IS NULL OR "menu_items"."image_color" ~ '^#[0-9a-f]{6}$');
--> statement-breakpoint
ALTER TABLE "menu_categories" ADD COLUMN "is_published" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "menu_categories" ADD COLUMN "available_from" time;
--> statement-breakpoint
ALTER TABLE "menu_categories" ADD COLUMN "available_to" time;
--> statement-breakpoint
ALTER TABLE "menu_categories" ADD CONSTRAINT "menu_categories_available_pair_check" CHECK (("menu_categories"."available_from" IS NULL) = ("menu_categories"."available_to" IS NULL));
