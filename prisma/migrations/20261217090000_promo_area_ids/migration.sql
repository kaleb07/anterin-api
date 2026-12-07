-- Promo ongkir (platform) per wilayah layanan; kosong = semua wilayah.
ALTER TABLE "promos" ADD COLUMN "area_ids" TEXT[] DEFAULT ARRAY[]::TEXT[];
