-- Dispatch rebutan (broadcast): satu pekerjaan ditawarkan ke banyak kurir sekaligus, dan satu kurir
-- boleh memegang beberapa tawaran. Yang dijaga hanya: satu tawaran terbuka per (pekerjaan, kurir).
DROP INDEX IF EXISTS "dispatch_offers_one_open_per_job";
DROP INDEX IF EXISTS "dispatch_offers_one_open_per_courier";
CREATE UNIQUE INDEX "dispatch_offers_one_open_per_job_courier"
  ON "dispatch_offers" ("job_type", "job_id", "courier_id") WHERE "status" = 'OFFERED';

-- Gelombang pencarian: 1 = radius dekat, 2 = radius diperluas, 3 = gabungan (diulang).
ALTER TABLE "dispatch_offers" ADD COLUMN "wave" INTEGER NOT NULL DEFAULT 1;
