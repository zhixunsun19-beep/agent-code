-- C25b：数据库兜底「一个场次的一个座位只能卖出一张有效票」。
--
-- 原来只靠 cinema-tickets.ts 里 showtime 行 FOR UPDATE + 代码判断重叠；
-- ticket_orders.seats 是数组，数据库挡不住并发下的双卖。
-- 这里把「占座」拆成一行一座，并用部分唯一索引兜底：
--   active = true 的行里，(showtime_id, seat) 必须唯一。
-- 订单变 cancelled / expired / refunded 时由代码在同一事务里置 active=false 释放座位，
-- 于是同一个座位可以再次被锁。
--
-- 枚举比较一律加 ::text（0036 的教训：同事务内用新枚举字面量会 unsafe use of new value）。
CREATE TABLE "ticket_seats" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "ticket_order_id" uuid NOT NULL,
  "showtime_id" uuid NOT NULL,
  "seat" text NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "ticket_seats_ticket_order_id_fkey" FOREIGN KEY ("ticket_order_id") REFERENCES "ticket_orders"("id") ON DELETE cascade,
  CONSTRAINT "ticket_seats_showtime_id_fkey" FOREIGN KEY ("showtime_id") REFERENCES "showtimes"("id") ON DELETE restrict
);
--> statement-breakpoint
-- 核心约束：一座一票。WHERE active 只约束「仍占座」的行，释放后允许重锁。
CREATE UNIQUE INDEX "ticket_seats_showtime_seat_active_uidx" ON "ticket_seats" USING btree ("showtime_id", "seat") WHERE "active";
--> statement-breakpoint
-- 回填：把现有 pending_confirm / issued 订单的每个座位补进来（active=true）。
-- 其它状态（cancelled/expired/refunded）不回填 —— 那些座位已释放。
-- 若老数据本身就有重叠，这一列会失败；空库和测试库不会，遇到应停下来问。
INSERT INTO "ticket_seats" ("ticket_order_id", "showtime_id", "seat", "active")
SELECT "ticket_orders"."id", "ticket_orders"."showtime_id", "unnest"("ticket_orders"."seats"), true
FROM "ticket_orders"
WHERE "ticket_orders"."status"::text IN ('pending_confirm', 'issued');