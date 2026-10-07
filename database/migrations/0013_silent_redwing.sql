CREATE TYPE "public"."business_type" AS ENUM('restaurant', 'cinema');--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "business_type" "business_type";--> statement-breakpoint
UPDATE "agents" SET "business_type" = 'restaurant' WHERE "kind" = 'venue' AND "business_type" IS NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_business_type_check" CHECK ((
        ("agents"."kind" = 'table' AND "agents"."business_type" IS NULL)
        OR ("agents"."kind" = 'venue' AND "agents"."business_type" IS NOT NULL)
      ));
