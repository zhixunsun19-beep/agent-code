ALTER TABLE "external_calls" ADD COLUMN "trace_id" text;--> statement-breakpoint
CREATE INDEX "external_calls_trace_id_idx" ON "external_calls" USING btree ("trace_id");