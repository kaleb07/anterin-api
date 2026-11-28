-- CreateEnum
CREATE TYPE "TicketResolution" AS ENUM ('REFUND', 'COMPLETE_JOB', 'CANCEL_JOB', 'NO_ACTION');

-- CreateEnum
CREATE TYPE "RefundFunder" AS ENUM ('MERCHANT', 'COURIER', 'PLATFORM');

-- CreateEnum
CREATE TYPE "ChatChannel" AS ENUM ('CUSTOMER_COURIER', 'CUSTOMER_MERCHANT');

-- CreateEnum
CREATE TYPE "NotificationCategory" AS ENUM ('ORDER', 'WALLET', 'PROMO', 'SYSTEM');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "JournalType" ADD VALUE 'ORDER_ADJUSTED';
ALTER TYPE "JournalType" ADD VALUE 'TICKET_REFUND';

-- AlterEnum
ALTER TYPE "OrderStatus" ADD VALUE 'CANCELLED_BY_ADMIN';

-- AlterEnum
ALTER TYPE "ParcelStatus" ADD VALUE 'CANCELLED_BY_ADMIN';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "TicketCategory" ADD VALUE 'ITEM_MISSING';
ALTER TYPE "TicketCategory" ADD VALUE 'DAMAGED';
ALTER TYPE "TicketCategory" ADD VALUE 'QUALITY';
ALTER TYPE "TicketCategory" ADD VALUE 'NOT_RECEIVED';
ALTER TYPE "TicketCategory" ADD VALUE 'COURIER_ISSUE';
ALTER TYPE "TicketCategory" ADD VALUE 'CUSTOMER_OTHER';
ALTER TYPE "TicketCategory" ADD VALUE 'CANNOT_PROCESS';
ALTER TYPE "TicketCategory" ADD VALUE 'CUSTOMER_CANCEL_REQUEST';
ALTER TYPE "TicketCategory" ADD VALUE 'MERCHANT_OTHER';
ALTER TYPE "TicketCategory" ADD VALUE 'CUSTOMER_UNREACHABLE';
ALTER TYPE "TicketCategory" ADD VALUE 'ADDRESS_NOT_FOUND';
ALTER TYPE "TicketCategory" ADD VALUE 'ORDER_REFUSED';
ALTER TYPE "TicketCategory" ADD VALUE 'VEHICLE_PROBLEM';
ALTER TYPE "TicketCategory" ADD VALUE 'ACCIDENT';
ALTER TYPE "TicketCategory" ADD VALUE 'COURIER_OTHER';

-- AlterTable
ALTER TABLE "order_items" ADD COLUMN     "removed_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "partner_applications" ADD COLUMN     "rating_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "rating_sum" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "support_tickets" ADD COLUMN     "internal_note" TEXT,
ADD COLUMN     "item_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "platform_covered" INTEGER,
ADD COLUMN     "refund_amount" INTEGER,
ADD COLUMN     "refund_funded_by" "RefundFunder",
ADD COLUMN     "reporter_role" TEXT NOT NULL DEFAULT 'SYSTEM',
ADD COLUMN     "requested_refund" INTEGER,
ADD COLUMN     "resolution" "TicketResolution",
ADD COLUMN     "resolution_note" TEXT;

-- CreateTable
CREATE TABLE "ticket_photos" (
    "id" TEXT NOT NULL,
    "ticket_id" TEXT NOT NULL,
    "asset_id" TEXT NOT NULL,

    CONSTRAINT "ticket_photos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_threads" (
    "id" TEXT NOT NULL,
    "job_type" "DispatchJobType" NOT NULL,
    "job_id" TEXT NOT NULL,
    "job_code" TEXT NOT NULL,
    "channel" "ChatChannel" NOT NULL,
    "customer_id" TEXT NOT NULL,
    "partner_id" TEXT NOT NULL,
    "last_message_at" TIMESTAMP(3),
    "last_message_preview" TEXT,
    "closed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_threads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_messages" (
    "id" TEXT NOT NULL,
    "thread_id" TEXT NOT NULL,
    "sender_id" TEXT NOT NULL,
    "sender_role" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_reads" (
    "thread_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "last_read_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chat_reads_pkey" PRIMARY KEY ("thread_id","user_id")
);

-- CreateTable
CREATE TABLE "shop_reviews" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "shop_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "comment" TEXT,
    "reply" TEXT,
    "replied_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shop_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "courier_ratings" (
    "id" TEXT NOT NULL,
    "job_type" "DispatchJobType" NOT NULL,
    "job_id" TEXT NOT NULL,
    "courier_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courier_ratings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "category" "NotificationCategory" NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "data" JSONB,
    "read_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ticket_photos_asset_id_key" ON "ticket_photos"("asset_id");

-- CreateIndex
CREATE INDEX "ticket_photos_ticket_id_idx" ON "ticket_photos"("ticket_id");

-- CreateIndex
CREATE INDEX "chat_threads_customer_id_last_message_at_idx" ON "chat_threads"("customer_id", "last_message_at");

-- CreateIndex
CREATE INDEX "chat_threads_partner_id_last_message_at_idx" ON "chat_threads"("partner_id", "last_message_at");

-- CreateIndex
CREATE UNIQUE INDEX "chat_threads_job_type_job_id_channel_key" ON "chat_threads"("job_type", "job_id", "channel");

-- CreateIndex
CREATE INDEX "chat_messages_thread_id_created_at_idx" ON "chat_messages"("thread_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "shop_reviews_order_id_key" ON "shop_reviews"("order_id");

-- CreateIndex
CREATE INDEX "shop_reviews_shop_id_created_at_idx" ON "shop_reviews"("shop_id", "created_at");

-- CreateIndex
CREATE INDEX "courier_ratings_courier_id_created_at_idx" ON "courier_ratings"("courier_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "courier_ratings_job_type_job_id_key" ON "courier_ratings"("job_type", "job_id");

-- CreateIndex
CREATE INDEX "notifications_user_id_created_at_idx" ON "notifications"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "notifications_user_id_read_at_idx" ON "notifications"("user_id", "read_at");

-- AddForeignKey
ALTER TABLE "ticket_photos" ADD CONSTRAINT "ticket_photos_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_photos" ADD CONSTRAINT "ticket_photos_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "uploaded_assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "chat_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_reads" ADD CONSTRAINT "chat_reads_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "chat_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ───────────── Guard tambahan (ditulis manual) ─────────────

-- Kiriman yang dibatalkan admin bisa belum punya kurir. (Dibandingkan sebagai teks agar nilai enum
-- baru tidak "dipakai" di transaksi yang sama dengan ALTER TYPE.)
ALTER TABLE "parcels" DROP CONSTRAINT "parcels_courier_required";
ALTER TABLE "parcels" ADD CONSTRAINT "parcels_courier_required" CHECK (
  "status"::text IN ('SEARCHING_COURIER', 'NO_COURIER', 'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_ADMIN')
  OR "courier_id" IS NOT NULL
);

ALTER TABLE "shop_reviews" ADD CONSTRAINT "shop_reviews_valid" CHECK (
  "rating" BETWEEN 1 AND 5 AND char_length(coalesce("comment", '')) <= 200
  AND char_length(coalesce("reply", '')) <= 200
);
ALTER TABLE "courier_ratings" ADD CONSTRAINT "courier_ratings_valid" CHECK ("rating" BETWEEN 1 AND 5);
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_body_valid" CHECK (
  char_length("body") BETWEEN 1 AND 1000
);
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_money_valid" CHECK (
  coalesce("refund_amount", 0) >= 0 AND coalesce("platform_covered", 0) >= 0
  AND coalesce("requested_refund", 0) >= 0
);
-- Satu laporan terbuka per pelapor per pekerjaan.
CREATE UNIQUE INDEX "support_tickets_one_open_per_reporter"
  ON "support_tickets" ("subject_type", "subject_id", "reporter_id")
  WHERE "status" <> 'RESOLVED' AND "reporter_id" IS NOT NULL;
