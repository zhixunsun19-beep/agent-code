-- C37c：店主轻身份 —— 每店独立口令（只存哈希）
ALTER TABLE "generic_merchants" ADD COLUMN "shop_token_hash" text;
--> statement-breakpoint
CREATE UNIQUE INDEX "generic_merchants_shop_token_hash_uidx"
  ON "generic_merchants" ("shop_token_hash")
  WHERE "shop_token_hash" IS NOT NULL;
