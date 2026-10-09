CREATE TABLE "personal_profile" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"display_name" text,
	"phone" text,
	"dietary" text,
	"taste" text,
	"default_budget_yuan" integer,
	"onboarded" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "personal_profile_budget_check" CHECK ("personal_profile"."default_budget_yuan" IS NULL OR "personal_profile"."default_budget_yuan" >= 0)
);
--> statement-breakpoint
ALTER TABLE "personal_profile" ADD CONSTRAINT "personal_profile_client_id_external_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."external_clients"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "personal_profile" ADD CONSTRAINT "personal_profile_client_id_unique" UNIQUE("client_id");
--> statement-breakpoint
CREATE TABLE "personal_companions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"label" text NOT NULL,
	"dietary" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "personal_companions" ADD CONSTRAINT "personal_companions_client_id_external_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."external_clients"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "personal_memories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "personal_memories" ADD CONSTRAINT "personal_memories_client_id_external_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."external_clients"("id") ON DELETE cascade ON UPDATE no action;
