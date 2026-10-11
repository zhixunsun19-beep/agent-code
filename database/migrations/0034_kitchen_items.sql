-- C23c：后厨看板逐道出餐。order_items 加行级后厨状态，客户端的「已提交」单按道显示进度。
ALTER TABLE "order_items" ADD COLUMN "kitchen_status" text DEFAULT 'queued' NOT NULL;
--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "kitchen_updated_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_kitchen_status_check" CHECK ("order_items"."kitchen_status" in ('queued', 'cooking', 'done'));
--> statement-breakpoint
-- 回填：已经 served 的订单，行全部设 done；preparing / ready 保持 queued（老数据粒度不够，不猜）
-- 用 ::text 比较 'served'：空库重放时 drizzle 会把多条迁移放进同一事务，
-- 'served' 是 0009 才 ADD VALUE 的，事务提交前不能当 enum 字面量用（同 0021 的做法）
UPDATE "order_items"
SET "kitchen_status" = 'done', "kitchen_updated_at" = now()
FROM "orders"
WHERE "order_items"."order_id" = "orders"."id" AND "orders"."status"::text = 'served';
--> statement-breakpoint
CREATE INDEX "order_items_order_id_kitchen_status_idx" ON "order_items" USING btree ("order_id","kitchen_status");
