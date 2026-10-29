-- C37d：审核状态机 draft → pending → published / rejected
ALTER TABLE "generic_merchants" ADD COLUMN "review_status" text NOT NULL DEFAULT 'draft';
--> statement-breakpoint
ALTER TABLE "generic_merchants" ADD COLUMN "rejection_reason" text;
--> statement-breakpoint
ALTER TABLE "generic_merchants" ADD CONSTRAINT "generic_merchants_review_status_check"
  CHECK ("review_status" IN ('draft', 'pending', 'published', 'rejected'));
--> statement-breakpoint
UPDATE "generic_merchants" SET "review_status" = 'published' WHERE "is_published" = true;
