-- Alur "daftar = akun saja" (2026-11-30): mitra terverifikasi yang lama di DRAFT tidak dihapus,
-- melainkan diingatkan lewat email (maks 2 kali). Kolom ini mencegah pengingat terkirim berulang.
ALTER TABLE "partner_applications"
  ADD COLUMN "draft_reminder_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "draft_reminded_at" TIMESTAMP(3);

ALTER TABLE "partner_applications" ADD CONSTRAINT "partner_applications_draft_reminder_count_valid"
  CHECK ("draft_reminder_count" >= 0);
