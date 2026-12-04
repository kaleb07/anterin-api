-- Ulasan teks pelanggan untuk kurir (pesanan makanan & kirim barang), opsional.
-- Hanya menambah kolom nullable; aman untuk data yang ada.

-- AlterTable
ALTER TABLE "courier_ratings" ADD COLUMN "comment" TEXT;
