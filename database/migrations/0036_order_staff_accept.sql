-- C24c：店员接单时间、谁取消的、店员取消原因。不加枚举值。
ALTER TABLE "orders" ADD COLUMN "accepted_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "cancelled_by" text;
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "staff_cancel_reason" text;
--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_cancelled_by_check" CHECK ("orders"."cancelled_by" IS NULL OR "orders"."cancelled_by" in ('customer', 'staff'));
--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_staff_cancel_reason_length_check" CHECK ("orders"."staff_cancel_reason" IS NULL OR char_length("orders"."staff_cancel_reason") <= 100);
--> statement-breakpoint
UPDATE "orders" SET "accepted_at" = coalesce("submitted_at", "updated_at") WHERE "status"::text IN ('preparing', 'ready', 'served') AND "accepted_at" IS NULL;
--> statement-breakpoint
UPDATE "orders" SET "cancelled_by" = 'customer' WHERE "status"::text = 'cancelled' AND "cancelled_by" IS NULL;
