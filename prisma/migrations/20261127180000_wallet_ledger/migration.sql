-- CreateEnum
CREATE TYPE "LedgerAccountType" AS ENUM ('USER_AVAILABLE', 'USER_HELD', 'ADMIN_BANK', 'COMMISSION', 'ESCROW');

-- CreateEnum
CREATE TYPE "JournalType" AS ENUM ('TOPUP_APPROVED', 'WITHDRAWAL_REQUESTED', 'WITHDRAWAL_COMPLETED', 'WITHDRAWAL_REJECTED', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "TopupStatus" AS ENUM ('AWAITING_TRANSFER', 'AWAITING_REVIEW', 'APPROVED', 'REJECTED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "WithdrawalStatus" AS ENUM ('REQUESTED', 'COMPLETED', 'REJECTED');

-- CreateTable
CREATE TABLE "ledger_accounts" (
    "id" TEXT NOT NULL,
    "type" "LedgerAccountType" NOT NULL,
    "user_id" TEXT,
    "balance" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_entries" (
    "id" TEXT NOT NULL,
    "type" "JournalType" NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "reference_type" TEXT,
    "reference_id" TEXT,
    "reference_code" TEXT,
    "description" TEXT NOT NULL,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "journal_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_lines" (
    "id" TEXT NOT NULL,
    "entry_id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "debit" INTEGER NOT NULL DEFAULT 0,
    "credit" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "journal_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "topup_requests" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "unique_code" INTEGER NOT NULL,
    "total_amount" INTEGER NOT NULL,
    "status" "TopupStatus" NOT NULL DEFAULT 'AWAITING_TRANSFER',
    "expires_at" TIMESTAMP(3) NOT NULL,
    "proof_asset_id" TEXT,
    "proof_etag" TEXT,
    "sender_name" TEXT,
    "sender_bank" TEXT,
    "proof_submitted_at" TIMESTAMP(3),
    "reviewed_by_id" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "reject_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "topup_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "withdrawals" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "fee" INTEGER NOT NULL DEFAULT 0,
    "bank_account_id" TEXT,
    "bank" "BankCode" NOT NULL,
    "account_number_enc" TEXT NOT NULL,
    "account_number_last4" TEXT NOT NULL,
    "holder_name" TEXT NOT NULL,
    "status" "WithdrawalStatus" NOT NULL DEFAULT 'REQUESTED',
    "due_at" TIMESTAMP(3) NOT NULL,
    "reference_number" TEXT,
    "proof_asset_id" TEXT,
    "reject_reason" TEXT,
    "processed_by_id" TEXT,
    "processed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "withdrawals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ledger_accounts_user_id_type_key" ON "ledger_accounts"("user_id", "type");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_idempotency_key_key" ON "journal_entries"("idempotency_key");

-- CreateIndex
CREATE INDEX "journal_entries_reference_type_reference_id_idx" ON "journal_entries"("reference_type", "reference_id");

-- CreateIndex
CREATE INDEX "journal_entries_type_created_at_idx" ON "journal_entries"("type", "created_at");

-- CreateIndex
CREATE INDEX "journal_entries_created_at_idx" ON "journal_entries"("created_at");

-- CreateIndex
CREATE INDEX "journal_lines_account_id_created_at_idx" ON "journal_lines"("account_id", "created_at");

-- CreateIndex
CREATE INDEX "journal_lines_entry_id_idx" ON "journal_lines"("entry_id");

-- CreateIndex
CREATE UNIQUE INDEX "topup_requests_code_key" ON "topup_requests"("code");

-- CreateIndex
CREATE UNIQUE INDEX "topup_requests_proof_asset_id_key" ON "topup_requests"("proof_asset_id");

-- CreateIndex
CREATE INDEX "topup_requests_user_id_created_at_idx" ON "topup_requests"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "topup_requests_status_created_at_idx" ON "topup_requests"("status", "created_at");

-- CreateIndex
CREATE INDEX "topup_requests_proof_etag_idx" ON "topup_requests"("proof_etag");

-- CreateIndex
CREATE UNIQUE INDEX "withdrawals_code_key" ON "withdrawals"("code");

-- CreateIndex
CREATE UNIQUE INDEX "withdrawals_proof_asset_id_key" ON "withdrawals"("proof_asset_id");

-- CreateIndex
CREATE INDEX "withdrawals_user_id_created_at_idx" ON "withdrawals"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "withdrawals_status_created_at_idx" ON "withdrawals"("status", "created_at");

-- AddForeignKey
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "topup_requests" ADD CONSTRAINT "topup_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "topup_requests" ADD CONSTRAINT "topup_requests_proof_asset_id_fkey" FOREIGN KEY ("proof_asset_id") REFERENCES "uploaded_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_bank_account_id_fkey" FOREIGN KEY ("bank_account_id") REFERENCES "bank_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_proof_asset_id_fkey" FOREIGN KEY ("proof_asset_id") REFERENCES "uploaded_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ═════════════ Pengaman ledger di level database (task.md Fase 5) ═════════════

-- Satu akun sistem per jenis (user_id NULL); akun pengguna hanya USER_*.
CREATE UNIQUE INDEX "ledger_accounts_one_system_per_type" ON "ledger_accounts" ("type") WHERE "user_id" IS NULL;
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_owner_type" CHECK (
  ("user_id" IS NULL AND "type" IN ('ADMIN_BANK', 'COMMISSION', 'ESCROW'))
  OR ("user_id" IS NOT NULL AND "type" IN ('USER_AVAILABLE', 'USER_HELD'))
);
-- Saldo pengguna & dana titipan tidak pernah negatif (anti-overdraft, juga saat race).
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_non_negative" CHECK (
  "type" IN ('ADMIN_BANK', 'COMMISSION') OR "balance" >= 0
);

-- Setiap baris: tepat satu sisi > 0, integer rupiah positif.
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_one_side" CHECK (
  "debit" >= 0 AND "credit" >= 0 AND (("debit" > 0) <> ("credit" > 0))
);

-- Akun sistem.
INSERT INTO "ledger_accounts" ("id", "type", "user_id", "balance") VALUES
  ('cledgeradminbank000000001', 'ADMIN_BANK', NULL, 0),
  ('cledgercommission00000001', 'COMMISSION', NULL, 0),
  ('cledgerescrow000000000001', 'ESCROW', NULL, 0);

-- 1) Saldo akun diperbarui OTOMATIS dari setiap baris jurnal (sisi normal akun).
CREATE FUNCTION ledger_apply_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "ledger_accounts"
  SET "balance" = "balance" + CASE
    WHEN "type" = 'ADMIN_BANK' THEN NEW."debit" - NEW."credit"
    ELSE NEW."credit" - NEW."debit"
  END
  WHERE "id" = NEW."account_id";
  RETURN NEW;
END $$;
CREATE TRIGGER "journal_lines_apply" AFTER INSERT ON "journal_lines"
  FOR EACH ROW EXECUTE FUNCTION ledger_apply_line();

-- 2) Saldo TIDAK bisa diubah langsung oleh aplikasi — hanya dari trigger di atas
--    (pg_trigger_depth() > 1). Jenis & pemilik akun tidak bisa diubah.
CREATE FUNCTION ledger_guard_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."type" <> OLD."type" OR NEW."user_id" IS DISTINCT FROM OLD."user_id" THEN
    RAISE EXCEPTION 'ledger_accounts: jenis/pemilik akun tidak boleh diubah';
  END IF;
  IF NEW."balance" <> OLD."balance" AND pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'ledger_accounts: saldo hanya boleh berubah lewat jurnal (LedgerService)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "ledger_accounts_guard" BEFORE UPDATE ON "ledger_accounts"
  FOR EACH ROW EXECUTE FUNCTION ledger_guard_account();

-- Akun baru selalu mulai dari 0 (saldo awal pun harus lewat jurnal).
CREATE FUNCTION ledger_guard_account_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."balance" <> 0 THEN
    RAISE EXCEPTION 'ledger_accounts: saldo awal harus 0';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "ledger_accounts_guard_insert" BEFORE INSERT ON "ledger_accounts"
  FOR EACH ROW EXECUTE FUNCTION ledger_guard_account_insert();

-- 3) Jurnal append-only: tidak bisa diubah/dihapus (koreksi = jurnal pembalik).
CREATE FUNCTION ledger_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '%: jurnal tidak boleh diubah atau dihapus', TG_TABLE_NAME;
END $$;
CREATE TRIGGER "journal_entries_append_only" BEFORE UPDATE OR DELETE ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION ledger_append_only();
CREATE TRIGGER "journal_lines_append_only" BEFORE UPDATE OR DELETE ON "journal_lines"
  FOR EACH ROW EXECUTE FUNCTION ledger_append_only();

-- 4) Setiap jurnal seimbang (Σdebit = Σkredit, ≥ 2 baris) — dicek saat COMMIT (deferred),
--    sehingga baris boleh dimasukkan satu per satu dalam transaksi.
CREATE FUNCTION ledger_check_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d bigint; c bigint; n int;
BEGIN
  SELECT COALESCE(SUM("debit"), 0), COALESCE(SUM("credit"), 0), COUNT(*)
    INTO d, c, n FROM "journal_lines" WHERE "entry_id" = NEW."entry_id";
  IF n < 2 OR d <> c THEN
    RAISE EXCEPTION 'journal % tidak seimbang (debit %, kredit %, baris %)', NEW."entry_id", d, c, n;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "journal_lines_balanced" AFTER INSERT ON "journal_lines"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_check_balanced();

-- ═════════════ Top up & penarikan ═════════════

-- Nominal transfer (nominal + kode unik) unik di antara top up yang masih terbuka,
-- supaya admin bisa mencocokkan mutasi bank tanpa ambigu.
CREATE UNIQUE INDEX "topup_requests_open_total_unique" ON "topup_requests" ("total_amount")
  WHERE "status" IN ('AWAITING_TRANSFER', 'AWAITING_REVIEW');
ALTER TABLE "topup_requests" ADD CONSTRAINT "topup_requests_amounts" CHECK (
  "amount" > 0 AND "unique_code" BETWEEN 1 AND 999 AND "total_amount" = "amount" + "unique_code"
);
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_amounts" CHECK ("amount" > 0 AND "fee" >= 0 AND "fee" < "amount");

-- Nomor urut kode TU-/WD-.
CREATE SEQUENCE "topup_code_seq" START 1;
CREATE SEQUENCE "withdrawal_code_seq" START 1;
