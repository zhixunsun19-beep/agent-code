-- C23a：菜品规格 / 辣度 / 加料。价格一律服务端算，规格与加料永不物理删除（订单行外键引用它们）。
CREATE TABLE "menu_item_variants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"menu_item_id" uuid NOT NULL,
	"name" text NOT NULL,
	"price_cents" integer NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"is_available" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "menu_item_variants_price_cents_check" CHECK ("menu_item_variants"."price_cents" >= 0)
);
--> statement-breakpoint
ALTER TABLE "menu_item_variants" ADD CONSTRAINT "menu_item_variants_menu_item_id_menu_items_id_fk" FOREIGN KEY ("menu_item_id") REFERENCES "public"."menu_items"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "menu_item_variants_menu_item_id_name_key" ON "menu_item_variants" USING btree ("menu_item_id","name");
--> statement-breakpoint
CREATE UNIQUE INDEX "menu_item_variants_default_uidx" ON "menu_item_variants" USING btree ("menu_item_id") WHERE "menu_item_variants"."is_default" = true;
--> statement-breakpoint
CREATE TABLE "menu_item_addons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"menu_item_id" uuid NOT NULL,
	"name" text NOT NULL,
	"price_cents" integer NOT NULL,
	"is_available" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "menu_item_addons_price_cents_check" CHECK ("menu_item_addons"."price_cents" >= 0)
);
--> statement-breakpoint
ALTER TABLE "menu_item_addons" ADD CONSTRAINT "menu_item_addons_menu_item_id_menu_items_id_fk" FOREIGN KEY ("menu_item_id") REFERENCES "public"."menu_items"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "menu_item_addons_menu_item_id_name_key" ON "menu_item_addons" USING btree ("menu_item_id","name");
--> statement-breakpoint
ALTER TABLE "menu_items" ADD COLUMN "spice_choices" integer[] DEFAULT '{}'::integer[] NOT NULL;
--> statement-breakpoint
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_spice_choices_check" CHECK ("menu_items"."spice_choices" <@ ARRAY[0,1,2,3]);
--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "variant_id" uuid;
--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "variant_name" text;
--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "spice_level" integer;
--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "addons" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "line_key" text;
--> statement-breakpoint
UPDATE "order_items" SET "line_key" = lower("menu_item_id"::text);
--> statement-breakpoint
ALTER TABLE "order_items" ALTER COLUMN "line_key" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_variant_id_menu_item_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."menu_item_variants"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_spice_level_check" CHECK ("order_items"."spice_level" between 0 and 3);
--> statement-breakpoint
ALTER TABLE "order_items" DROP CONSTRAINT "order_items_order_id_menu_item_id_key";
--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_line_key_key" UNIQUE ("order_id","line_key");
