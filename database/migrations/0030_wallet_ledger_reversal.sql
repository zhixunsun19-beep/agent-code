-- 影院拒付时冲回已扣的虚拟币
ALTER TABLE "wallet_ledger" DROP CONSTRAINT IF EXISTS "wallet_ledger_kind_check";
--> statement-breakpoint
ALTER TABLE "wallet_ledger" ADD CONSTRAINT "wallet_ledger_kind_check" CHECK ("kind" in ('seed', 'debit', 'refund', 'reversal'));
