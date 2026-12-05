-- Buka manual di luar jam operasional (merchant menekan "Buka" setelah jam tutup).
ALTER TABLE "shops" ADD COLUMN "manual_open_at" TIMESTAMP(3);
