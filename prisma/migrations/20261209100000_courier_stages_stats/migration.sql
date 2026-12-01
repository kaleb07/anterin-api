-- Tahap kurir & statistik kurir:
-- - orders: tiba di warung/tujuan, item dicek saat diambil lewat aplikasi kurir, foto bukti jemput
--   (PICKUP_PROOF) & serah terima (DELIVERY_PROOF, opsional).
-- - parcels: tiba di tujuan, foto bukti serah terima (opsional).
-- - courier_online_sessions: sesi online kurir untuk "online hari ini" (K01).

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "courier_arrived_drop_at" TIMESTAMP(3),
ADD COLUMN     "courier_arrived_pickup_at" TIMESTAMP(3),
ADD COLUMN     "delivery_proof_asset_id" TEXT,
ADD COLUMN     "picked_items_checked" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "pickup_proof_asset_id" TEXT;

-- AlterTable
ALTER TABLE "parcels" ADD COLUMN     "arrived_at_drop_at" TIMESTAMP(3),
ADD COLUMN     "delivery_proof_asset_id" TEXT;

-- CreateTable
CREATE TABLE "courier_online_sessions" (
    "id" TEXT NOT NULL,
    "courier_id" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL,
    "ended_at" TIMESTAMP(3),
    "end_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courier_online_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "courier_online_sessions_courier_id_started_at_idx" ON "courier_online_sessions"("courier_id", "started_at");

-- CreateIndex
CREATE UNIQUE INDEX "orders_pickup_proof_asset_id_key" ON "orders"("pickup_proof_asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "orders_delivery_proof_asset_id_key" ON "orders"("delivery_proof_asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "parcels_delivery_proof_asset_id_key" ON "parcels"("delivery_proof_asset_id");

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_pickup_proof_asset_id_fkey" FOREIGN KEY ("pickup_proof_asset_id") REFERENCES "uploaded_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_delivery_proof_asset_id_fkey" FOREIGN KEY ("delivery_proof_asset_id") REFERENCES "uploaded_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parcels" ADD CONSTRAINT "parcels_delivery_proof_asset_id_fkey" FOREIGN KEY ("delivery_proof_asset_id") REFERENCES "uploaded_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_online_sessions" ADD CONSTRAINT "courier_online_sessions_courier_id_fkey" FOREIGN KEY ("courier_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ───────────── Guard tambahan (ditulis manual) ─────────────

-- Maks satu sesi terbuka per kurir (buka sesi yang balapan → P2002, diabaikan aplikasi).
CREATE UNIQUE INDEX "courier_online_sessions_one_open" ON "courier_online_sessions"("courier_id") WHERE "ended_at" IS NULL;

ALTER TABLE "courier_online_sessions" ADD CONSTRAINT "courier_online_sessions_valid" CHECK (
  ("ended_at" IS NULL OR "ended_at" >= "started_at")
  AND ("end_reason" IS NULL OR "end_reason" IN ('MANUAL', 'INACTIVE', 'ADMIN', 'STALE'))
);

-- Statistik kurir & riwayat (GET /courier/stats, /courier/jobs): pendapatan per hari/minggu.
CREATE INDEX "orders_courier_delivered" ON "orders"("courier_id", "delivered_at") WHERE "courier_id" IS NOT NULL;
CREATE INDEX "parcels_courier_delivered" ON "parcels"("courier_id", "delivered_at") WHERE "courier_id" IS NOT NULL;
