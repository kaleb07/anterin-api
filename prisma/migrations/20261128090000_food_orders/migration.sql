-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('PENDING_MERCHANT', 'ACCEPTED', 'COOKING', 'READY', 'PICKED_UP', 'DELIVERED', 'REJECTED', 'AUTO_CANCELLED', 'CANCELLED_BY_CUSTOMER');

-- CreateEnum
CREATE TYPE "OrderCancelReason" AS ENUM ('WRONG_MENU', 'WRONG_ADDRESS', 'CHANGE_SHOP', 'OTHER');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "JournalType" ADD VALUE 'ORDER_HOLD';
ALTER TYPE "JournalType" ADD VALUE 'ORDER_REFUND';
ALTER TYPE "JournalType" ADD VALUE 'ORDER_SETTLED';

-- CreateTable
CREATE TABLE "orders" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "shop_id" TEXT NOT NULL,
    "courier_id" TEXT,
    "status" "OrderStatus" NOT NULL DEFAULT 'PENDING_MERCHANT',
    "shop_name" TEXT NOT NULL,
    "delivery_label" TEXT,
    "delivery_address" TEXT NOT NULL,
    "delivery_detail" TEXT,
    "receiver_name" TEXT NOT NULL,
    "receiver_phone" TEXT NOT NULL,
    "delivery_lat" DOUBLE PRECISION NOT NULL,
    "delivery_lng" DOUBLE PRECISION NOT NULL,
    "courier_note" TEXT,
    "shop_note" TEXT,
    "original_subtotal" INTEGER NOT NULL,
    "subtotal" INTEGER NOT NULL,
    "item_discount" INTEGER NOT NULL DEFAULT 0,
    "delivery_fee" INTEGER NOT NULL,
    "delivery_discount" INTEGER NOT NULL DEFAULT 0,
    "total" INTEGER NOT NULL,
    "promo_id" TEXT,
    "promo_title" TEXT,
    "distance_meters" INTEGER NOT NULL,
    "travel_minutes" INTEGER NOT NULL,
    "commission_pct" INTEGER NOT NULL,
    "courier_cut_pct" INTEGER NOT NULL,
    "merchant_earning" INTEGER NOT NULL,
    "courier_earning" INTEGER NOT NULL,
    "platform_earning" INTEGER NOT NULL,
    "prep_minutes" INTEGER,
    "merchant_deadline" TIMESTAMP(3) NOT NULL,
    "cancel_reason" "OrderCancelReason",
    "cancel_note" TEXT,
    "merchant_ack_at" TIMESTAMP(3),
    "accepted_at" TIMESTAMP(3),
    "cooking_at" TIMESTAMP(3),
    "ready_at" TIMESTAMP(3),
    "courier_assigned_at" TIMESTAMP(3),
    "picked_up_at" TIMESTAMP(3),
    "delivered_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_items" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "menu_item_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "qty" INTEGER NOT NULL,
    "unit_price" INTEGER NOT NULL,
    "effective_unit_price" INTEGER NOT NULL,
    "special_promo_id" TEXT,
    "line_total" INTEGER NOT NULL,
    "note" TEXT,

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_events" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "from_status" "OrderStatus",
    "to_status" "OrderStatus" NOT NULL,
    "actor_id" TEXT,
    "actor_role" TEXT NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "orders_code_key" ON "orders"("code");

-- CreateIndex
CREATE INDEX "orders_customer_id_created_at_idx" ON "orders"("customer_id", "created_at");

-- CreateIndex
CREATE INDEX "orders_shop_id_status_created_at_idx" ON "orders"("shop_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "orders_courier_id_status_idx" ON "orders"("courier_id", "status");

-- CreateIndex
CREATE INDEX "orders_status_merchant_deadline_idx" ON "orders"("status", "merchant_deadline");

-- CreateIndex
CREATE INDEX "order_items_order_id_idx" ON "order_items"("order_id");

-- CreateIndex
CREATE INDEX "order_events_order_id_created_at_idx" ON "order_events"("order_id", "created_at");

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_courier_id_fkey" FOREIGN KEY ("courier_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_menu_item_id_fkey" FOREIGN KEY ("menu_item_id") REFERENCES "menu_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ───────────── Guard tambahan (ditulis manual) ─────────────

-- Nomor pesanan "ANT-2001", "ANT-2002", … (dipakai juga kirim barang di Fase 7).
CREATE SEQUENCE "order_code_seq" START WITH 2001;

-- Uang selalu integer rupiah ≥ 0 dan rincian konsisten dengan total.
ALTER TABLE "orders" ADD CONSTRAINT "orders_money_non_negative" CHECK (
  "original_subtotal" >= 0 AND "subtotal" >= 0 AND "item_discount" >= 0 AND "delivery_fee" >= 0
  AND "delivery_discount" >= 0 AND "total" >= 0 AND "merchant_earning" >= 0 AND "courier_earning" >= 0
  AND "delivery_discount" <= "delivery_fee" AND "item_discount" <= "subtotal"
);
ALTER TABLE "orders" ADD CONSTRAINT "orders_total_consistent" CHECK (
  "total" = "subtotal" - "item_discount" + "delivery_fee" - "delivery_discount"
);
ALTER TABLE "orders" ADD CONSTRAINT "orders_split_consistent" CHECK (
  "merchant_earning" + "courier_earning" + "platform_earning" = "total"
);
ALTER TABLE "orders" ADD CONSTRAINT "orders_pct_range" CHECK (
  "commission_pct" BETWEEN 0 AND 100 AND "courier_cut_pct" BETWEEN 0 AND 100
);
-- Pesanan yang sudah diambil/selesai pasti punya kurir.
ALTER TABLE "orders" ADD CONSTRAINT "orders_courier_required" CHECK (
  "status" NOT IN ('PICKED_UP', 'DELIVERED') OR "courier_id" IS NOT NULL
);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_valid" CHECK (
  "qty" > 0 AND "unit_price" >= 0 AND "effective_unit_price" >= 0
  AND "effective_unit_price" <= "unit_price" AND "line_total" = "effective_unit_price" * "qty"
);

-- Jejak status append-only.
CREATE FUNCTION order_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'order_events: jejak status tidak boleh diubah/dihapus';
END $$;
CREATE TRIGGER "order_events_no_update" BEFORE UPDATE OR DELETE ON "order_events"
  FOR EACH ROW EXECUTE FUNCTION order_events_append_only();

-- Satu pesanan per promo per redemption (dirujuk saat pembatalan).
CREATE INDEX "promo_redemptions_order_id_idx" ON "promo_redemptions" ("order_id");
