CREATE TABLE "wallet_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"amount_cents" integer NOT NULL,
	"kind" text NOT NULL,
	"merchant_name" text,
	"item_label" text NOT NULL,
	"status" text DEFAULT 'posted' NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wallet_ledger_kind_check" CHECK ("wallet_ledger"."kind" in ('seed', 'debit', 'refund')),
	CONSTRAINT "wallet_ledger_status_check" CHECK ("wallet_ledger"."status" in ('posted'))
);
--> statement-breakpoint
ALTER TABLE "wallet_ledger" ADD CONSTRAINT "wallet_ledger_client_id_external_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."external_clients"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "wallet_ledger_idempotency_key_uidx" ON "wallet_ledger" USING btree ("idempotency_key");
--> statement-breakpoint
CREATE INDEX "wallet_ledger_client_created_idx" ON "wallet_ledger" USING btree ("client_id","created_at");
--> statement-breakpoint
CREATE TABLE "personal_payment_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"merchant_name" text NOT NULL,
	"item_label" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "personal_payment_drafts_amount_check" CHECK ("personal_payment_drafts"."amount_cents" > 0)
);
--> statement-breakpoint
ALTER TABLE "personal_payment_drafts" ADD CONSTRAINT "personal_payment_drafts_client_id_external_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."external_clients"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "personal_payment_drafts_idempotency_uidx" ON "personal_payment_drafts" USING btree ("idempotency_key");
