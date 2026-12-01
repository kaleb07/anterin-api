-- Foto bukti serah terima kurir (makanan & kirim barang), privat seperti PICKUP_PROOF.
-- Dipisah dari migrasi berikutnya: nilai enum baru tidak boleh dipakai di transaksi yang sama.

-- AlterEnum
ALTER TYPE "UploadPurpose" ADD VALUE 'DELIVERY_PROOF';
