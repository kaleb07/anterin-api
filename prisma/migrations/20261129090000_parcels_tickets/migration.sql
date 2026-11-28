-- CreateEnum
CREATE TYPE "ParcelStatus" AS ENUM ('SEARCHING_COURIER', 'ASSIGNED', 'PICKED_UP', 'IN_TRANSIT', 'DELIVERED', 'NO_COURIER', 'CANCELLED_BY_CUSTOMER');

-- CreateEnum
CREATE TYPE "ParcelSize" AS ENUM ('SMALL', 'MEDIUM', 'LARGE');

-- CreateEnum
CREATE TYPE "ParcelGoodsType" AS ENUM ('DOCUMENT', 'CLOTHING', 'FOOD', 'ELECTRONICS', 'OTHER');

-- CreateEnum
CREATE TYPE "ParcelCancelReason" AS ENUM ('WRONG_ADDRESS', 'NOT_READY', 'COURIER_TOO_LONG', 'OTHER');

-- CreateEnum
CREATE TYPE "TicketCategory" AS ENUM ('PIN_LOCKED');

-- CreateEnum
CREATE TYPE "TicketPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH');

-- CreateEnum
CREATE TYPE "TicketStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'RESOLVED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "JournalType" ADD VALUE 'PARCEL_HOLD';
ALTER TYPE "JournalType" ADD VALUE 'PARCEL_REFUND';
ALTER TYPE "JournalType" ADD VALUE 'PARCEL_SETTLED';

-- CreateTable
CREATE TABLE "parcels" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "sender_id" TEXT NOT NULL,
    "courier_id" TEXT,
    "status" "ParcelStatus" NOT NULL DEFAULT 'SEARCHING_COURIER',
    "pickup_address" TEXT NOT NULL,
    "pickup_detail" TEXT,
    "pickup_lat" DOUBLE PRECISION NOT NULL,
    "pickup_lng" DOUBLE PRECISION NOT NULL,
    "sender_name" TEXT NOT NULL,
    "sender_phone" TEXT,
    "drop_address" TEXT NOT NULL,
    "drop_detail" TEXT,
    "drop_lat" DOUBLE PRECISION NOT NULL,
    "drop_lng" DOUBLE PRECISION NOT NULL,
    "receiver_name" TEXT NOT NULL,
    "receiver_phone" TEXT NOT NULL,
    "courier_note" TEXT,
    "size" "ParcelSize" NOT NULL,
    "weight_grams" INTEGER NOT NULL,
    "goods_type" "ParcelGoodsType" NOT NULL,
    "goods_note" TEXT,
    "prohibited_consent_at" TIMESTAMP(3) NOT NULL,
    "base_fee" INTEGER NOT NULL,
    "weight_fee" INTEGER NOT NULL,
    "total" INTEGER NOT NULL,
    "distance_meters" INTEGER NOT NULL,
    "travel_minutes" INTEGER NOT NULL,
    "courier_cut_pct" INTEGER NOT NULL,
    "courier_earning" INTEGER NOT NULL,
    "platform_earning" INTEGER NOT NULL,
    "pin_enc" TEXT NOT NULL,
    "pin_attempts" INTEGER NOT NULL DEFAULT 0,
    "pin_locked_at" TIMESTAMP(3),
    "pickup_proof_asset_id" TEXT,
    "search_deadline" TIMESTAMP(3) NOT NULL,
    "cancel_reason" "ParcelCancelReason",
    "cancel_note" TEXT,
    "assigned_at" TIMESTAMP(3),
    "arrived_at_pickup_at" TIMESTAMP(3),
    "picked_up_at" TIMESTAMP(3),
    "in_transit_at" TIMESTAMP(3),
    "delivered_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "parcels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "parcel_events" (
    "id" TEXT NOT NULL,
    "parcel_id" TEXT NOT NULL,
    "from_status" "ParcelStatus",
    "to_status" "ParcelStatus" NOT NULL,
    "actor_id" TEXT,
    "actor_role" TEXT NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "parcel_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_tickets" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "category" "TicketCategory" NOT NULL,
    "priority" "TicketPriority" NOT NULL DEFAULT 'NORMAL',
    "status" "TicketStatus" NOT NULL DEFAULT 'OPEN',
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "reporter_id" TEXT,
    "subject_type" TEXT NOT NULL,
    "subject_id" TEXT NOT NULL,
    "subject_code" TEXT NOT NULL,
    "sla_due_at" TIMESTAMP(3) NOT NULL,
    "resolved_at" TIMESTAMP(3),
    "resolved_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "support_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "parcels_code_key" ON "parcels"("code");

-- CreateIndex
CREATE UNIQUE INDEX "parcels_pickup_proof_asset_id_key" ON "parcels"("pickup_proof_asset_id");

-- CreateIndex
CREATE INDEX "parcels_sender_id_created_at_idx" ON "parcels"("sender_id", "created_at");

-- CreateIndex
CREATE INDEX "parcels_courier_id_status_idx" ON "parcels"("courier_id", "status");

-- CreateIndex
CREATE INDEX "parcels_status_search_deadline_idx" ON "parcels"("status", "search_deadline");

-- CreateIndex
CREATE INDEX "parcel_events_parcel_id_created_at_idx" ON "parcel_events"("parcel_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "support_tickets_code_key" ON "support_tickets"("code");

-- CreateIndex
CREATE INDEX "support_tickets_status_priority_sla_due_at_idx" ON "support_tickets"("status", "priority", "sla_due_at");

-- CreateIndex
CREATE INDEX "support_tickets_subject_type_subject_id_idx" ON "support_tickets"("subject_type", "subject_id");

-- AddForeignKey
ALTER TABLE "parcels" ADD CONSTRAINT "parcels_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parcels" ADD CONSTRAINT "parcels_courier_id_fkey" FOREIGN KEY ("courier_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parcels" ADD CONSTRAINT "parcels_pickup_proof_asset_id_fkey" FOREIGN KEY ("pickup_proof_asset_id") REFERENCES "uploaded_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parcel_events" ADD CONSTRAINT "parcel_events_parcel_id_fkey" FOREIGN KEY ("parcel_id") REFERENCES "parcels"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ───────────── Guard tambahan (ditulis manual) ─────────────

-- Nomor tiket "KND-1001", …
CREATE SEQUENCE "ticket_code_seq" START WITH 1001;

ALTER TABLE "parcels" ADD CONSTRAINT "parcels_money_valid" CHECK (
  "base_fee" >= 0 AND "weight_fee" >= 0 AND "total" = "base_fee" + "weight_fee"
  AND "courier_earning" >= 0 AND "courier_earning" + "platform_earning" = "total"
  AND "courier_cut_pct" BETWEEN 0 AND 100
);
-- Batas berat per ukuran (05): Kecil 5 kg, Sedang 10 kg, Besar 20 kg.
ALTER TABLE "parcels" ADD CONSTRAINT "parcels_weight_valid" CHECK (
  "weight_grams" > 0 AND "weight_grams" <= CASE "size"
    WHEN 'SMALL' THEN 5000 WHEN 'MEDIUM' THEN 10000 ELSE 20000 END
);
ALTER TABLE "parcels" ADD CONSTRAINT "parcels_pin_attempts_valid" CHECK (
  "pin_attempts" BETWEEN 0 AND 5
);
-- Paket yang sudah dijemput pasti punya kurir & foto bukti jemput.
ALTER TABLE "parcels" ADD CONSTRAINT "parcels_courier_required" CHECK (
  "status" IN ('SEARCHING_COURIER', 'NO_COURIER', 'CANCELLED_BY_CUSTOMER') OR "courier_id" IS NOT NULL
);
ALTER TABLE "parcels" ADD CONSTRAINT "parcels_pickup_proof_required" CHECK (
  "status" NOT IN ('PICKED_UP', 'IN_TRANSIT', 'DELIVERED') OR "picked_up_at" IS NOT NULL
);

-- Jejak status append-only (fungsi dari migrasi food_orders dipakai ulang).
CREATE TRIGGER "parcel_events_no_update" BEFORE UPDATE OR DELETE ON "parcel_events"
  FOR EACH ROW EXECUTE FUNCTION order_events_append_only();
