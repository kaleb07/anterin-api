-- Chat kurir ↔ warung untuk pesanan makanan. Baris chat_threads kanal ini menyimpan pemilik warung
-- di customer_id dan kurir yang sedang ditugaskan di partner_id.

-- AlterEnum
ALTER TYPE "ChatChannel" ADD VALUE 'COURIER_MERCHANT';
