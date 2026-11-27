-- CreateEnum
CREATE TYPE "PromoType" AS ENUM ('PCT', 'NOMINAL', 'ITEM_PRICE', 'DELIVERY_FEE');

-- CreateEnum
CREATE TYPE "PromoStatus" AS ENUM ('DRAFT', 'ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "PromoScope" AS ENUM ('ALL', 'SELECTED');

-- CreateEnum
CREATE TYPE "PromoCustomerLimit" AS ENUM ('UNLIMITED', 'ONCE_PER_DAY', 'ONCE_PER_PROMO');

-- CreateTable
CREATE TABLE "promos" (
    "id" TEXT NOT NULL,
    "shop_id" TEXT,
    "type" "PromoType" NOT NULL,
    "status" "PromoStatus" NOT NULL DEFAULT 'DRAFT',
    "title" TEXT NOT NULL,
    "terms" TEXT,
    "percent" INTEGER,
    "amount" INTEGER,
    "max_discount" INTEGER,
    "min_subtotal" INTEGER NOT NULL DEFAULT 0,
    "scope" "PromoScope" NOT NULL DEFAULT 'ALL',
    "stack_with_special_price" BOOLEAN NOT NULL DEFAULT false,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3) NOT NULL,
    "days_of_week" INTEGER[],
    "start_minute" INTEGER,
    "end_minute" INTEGER,
    "quota_total" INTEGER,
    "used_count" INTEGER NOT NULL DEFAULT 0,
    "customer_limit" "PromoCustomerLimit" NOT NULL DEFAULT 'UNLIMITED',
    "created_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "promos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promo_items" (
    "promo_id" TEXT NOT NULL,
    "menu_item_id" TEXT NOT NULL,
    "special_price" INTEGER,

    CONSTRAINT "promo_items_pkey" PRIMARY KEY ("promo_id","menu_item_id")
);

-- CreateTable
CREATE TABLE "promo_redemptions" (
    "id" TEXT NOT NULL,
    "promo_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "order_id" TEXT,
    "discount" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "promo_redemptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_by_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "settings_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "promos_shop_id_status_idx" ON "promos"("shop_id", "status");

-- CreateIndex
CREATE INDEX "promos_type_status_idx" ON "promos"("type", "status");

-- CreateIndex
CREATE INDEX "promo_items_menu_item_id_idx" ON "promo_items"("menu_item_id");

-- CreateIndex
CREATE INDEX "promo_redemptions_promo_id_user_id_created_at_idx" ON "promo_redemptions"("promo_id", "user_id", "created_at");

-- AddForeignKey
ALTER TABLE "promos" ADD CONSTRAINT "promos_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promo_items" ADD CONSTRAINT "promo_items_promo_id_fkey" FOREIGN KEY ("promo_id") REFERENCES "promos"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promo_items" ADD CONSTRAINT "promo_items_menu_item_id_fkey" FOREIGN KEY ("menu_item_id") REFERENCES "menu_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promo_redemptions" ADD CONSTRAINT "promo_redemptions_promo_id_fkey" FOREIGN KEY ("promo_id") REFERENCES "promos"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── Constraint tambahan ─────────────
ALTER TABLE "promos" ADD CONSTRAINT "promos_values_valid" CHECK (
  ("percent" IS NULL OR "percent" BETWEEN 1 AND 90)
  AND ("amount" IS NULL OR "amount" > 0)
  AND ("max_discount" IS NULL OR "max_discount" > 0)
  AND "min_subtotal" >= 0
  AND "used_count" >= 0
  AND ("quota_total" IS NULL OR "quota_total" > 0)
  AND "starts_at" < "ends_at"
  AND (("start_minute" IS NULL AND "end_minute" IS NULL) OR ("start_minute" < "end_minute"))
);
-- Jenis promo sesuai pemilik: warung (PCT/NOMINAL/ITEM_PRICE) vs platform (DELIVERY_FEE).
ALTER TABLE "promos" ADD CONSTRAINT "promos_owner_type" CHECK (
  ("shop_id" IS NULL AND "type" = 'DELIVERY_FEE') OR ("shop_id" IS NOT NULL AND "type" <> 'DELIVERY_FEE')
);
-- Kuota tidak pernah terlampaui (dijaga juga di UPDATE ... WHERE saat checkout).
ALTER TABLE "promos" ADD CONSTRAINT "promos_quota_not_exceeded" CHECK ("quota_total" IS NULL OR "used_count" <= "quota_total");
ALTER TABLE "promo_items" ADD CONSTRAINT "promo_items_special_price_positive" CHECK ("special_price" IS NULL OR "special_price" > 0);
ALTER TABLE "promo_redemptions" ADD CONSTRAINT "promo_redemptions_discount" CHECK ("discount" >= 0);
