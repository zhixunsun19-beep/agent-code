ALTER TABLE "agents" DROP CONSTRAINT "agents_business_type_check";--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_business_type_check" CHECK ((
        ("agents"."kind" = 'table' AND "agents"."business_type" IS NULL AND "agents"."cinema_id" IS NULL AND "agents"."restaurant_id" IS NOT NULL AND "agents"."mall_id" IS NULL)
        OR ("agents"."kind" = 'venue' AND "agents"."business_type" = 'restaurant' AND "agents"."restaurant_id" IS NOT NULL AND "agents"."cinema_id" IS NULL)
        OR ("agents"."kind" = 'venue' AND "agents"."business_type" = 'cinema' AND "agents"."cinema_id" IS NOT NULL AND "agents"."restaurant_id" IS NULL)
        OR ("agents"."kind" = 'venue' AND "agents"."business_type"::text = 'mall' AND "agents"."mall_id" IS NOT NULL AND "agents"."restaurant_id" IS NULL AND "agents"."cinema_id" IS NULL)
      ));