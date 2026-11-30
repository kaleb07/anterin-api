-- Unggah ulang bukti top up setelah ditolak (11i, GAP-1): REJECTED → AWAITING_REVIEW dalam 24 jam
-- sejak ditolak, maks. 3 penolakan. `rejection_count` membatasi unggah ulang; `topup_rejections`
-- menyimpan cuplikan tiap penolakan (alasan, peninjau, bukti lama) untuk riwayat admin.
-- Indeks unik parsial "topup_requests_open_total_unique" tetap berlaku saat top up dibuka lagi.

-- AlterTable
ALTER TABLE "topup_requests" ADD COLUMN     "rejection_count" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "topup_requests" ADD CONSTRAINT "topup_requests_rejection_count_valid"
  CHECK ("rejection_count" >= 0);

-- CreateTable
CREATE TABLE "topup_rejections" (
    "id" TEXT NOT NULL,
    "topup_id" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "reviewed_by_id" TEXT NOT NULL,
    "reviewed_at" TIMESTAMP(3) NOT NULL,
    "proof_asset_id" TEXT,
    "proof_etag" TEXT,
    "sender_name" TEXT,
    "sender_bank" TEXT,
    "proof_submitted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "topup_rejections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "topup_rejections_proof_asset_id_key" ON "topup_rejections"("proof_asset_id");

-- CreateIndex
CREATE INDEX "topup_rejections_topup_id_reviewed_at_idx" ON "topup_rejections"("topup_id", "reviewed_at");

-- CreateIndex
CREATE INDEX "topup_rejections_proof_etag_idx" ON "topup_rejections"("proof_etag");

-- AddForeignKey
ALTER TABLE "topup_rejections" ADD CONSTRAINT "topup_rejections_topup_id_fkey" FOREIGN KEY ("topup_id") REFERENCES "topup_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "topup_rejections" ADD CONSTRAINT "topup_rejections_proof_asset_id_fkey" FOREIGN KEY ("proof_asset_id") REFERENCES "uploaded_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill: top up yang sudah ditolak sebelum migrasi ini dihitung sebagai 1 penolakan
-- (riwayat diisi dari kolom yang ada) agar aturan unggah ulang konsisten.
INSERT INTO "topup_rejections" (
  "id", "topup_id", "reason", "reviewed_by_id", "reviewed_at", "proof_asset_id", "proof_etag",
  "sender_name", "sender_bank", "proof_submitted_at", "created_at"
)
SELECT 'trj' || md5("id"), "id", "reject_reason", "reviewed_by_id", "reviewed_at", "proof_asset_id",
  "proof_etag", "sender_name", "sender_bank", "proof_submitted_at", "reviewed_at"
FROM "topup_requests"
WHERE "status" = 'REJECTED' AND "reject_reason" IS NOT NULL AND "reviewed_by_id" IS NOT NULL
  AND "reviewed_at" IS NOT NULL;

UPDATE "topup_requests" SET "rejection_count" = 1 WHERE "status" = 'REJECTED';
