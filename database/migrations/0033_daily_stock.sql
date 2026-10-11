-- C23b：今日售罄 / 当天份数（估清、沽清）。份数按北京日期分开记，第二天自然恢复。
CREATE TABLE "menu_item_daily_stock" (
	"menu_item_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"quota" integer,
	"sold" integer DEFAULT 0 NOT NULL,
	"sold_out" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "menu_item_daily_stock_pkey" PRIMARY KEY ("menu_item_id","business_date"),
	CONSTRAINT "menu_item_daily_stock_sold_check" CHECK ("menu_item_daily_stock"."sold" >= 0),
	CONSTRAINT "menu_item_daily_stock_quota_check" CHECK ("menu_item_daily_stock"."quota" IS NULL OR "menu_item_daily_stock"."quota" >= 0),
	CONSTRAINT "menu_item_daily_stock_sold_le_quota_check" CHECK ("menu_item_daily_stock"."quota" IS NULL OR "menu_item_daily_stock"."sold" <= "menu_item_daily_stock"."quota")
);
--> statement-breakpoint
ALTER TABLE "menu_item_daily_stock" ADD CONSTRAINT "menu_item_daily_stock_menu_item_id_menu_items_id_fk" FOREIGN KEY ("menu_item_id") REFERENCES "public"."menu_items"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "stock_date" date;
