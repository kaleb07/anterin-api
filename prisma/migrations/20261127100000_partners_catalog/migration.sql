-- CreateEnum
CREATE TYPE "UploadPurpose" AS ENUM ('MENU_PHOTO', 'SHOP_BANNER', 'AVATAR', 'TOPUP_PROOF', 'PARTNER_DOCUMENT', 'REPORT_PHOTO', 'PICKUP_PROOF');

-- CreateEnum
CREATE TYPE "UploadStatus" AS ENUM ('PENDING', 'ATTACHED');

-- CreateEnum
CREATE TYPE "PartnerType" AS ENUM ('MERCHANT', 'COURIER');

-- CreateEnum
CREATE TYPE "ApplicationStatus" AS ENUM ('DRAFT', 'REVIEW', 'NEEDS_FIX', 'ACTIVE');

-- CreateEnum
CREATE TYPE "ApplicationItemKind" AS ENUM ('KTP', 'SHOP_PHOTO', 'MENU_PHOTO', 'NIB', 'SHOP_DATA', 'SHOP_LOCATION', 'SIM_C', 'STNK', 'SELFIE_KTP', 'VEHICLE_DATA', 'BANK_ACCOUNT');

-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM ('PENDING', 'ACCEPTED', 'NEEDS_FIX');

-- CreateEnum
CREATE TYPE "VehicleType" AS ENUM ('MOTOR');

-- CreateEnum
CREATE TYPE "ShopOperationalStatus" AS ENUM ('OPEN', 'CLOSED', 'BREAK');

-- CreateTable
CREATE TABLE "service_areas" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_areas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "uploaded_assets" (
    "id" TEXT NOT NULL,
    "owner_id" TEXT NOT NULL,
    "purpose" "UploadPurpose" NOT NULL,
    "public_id" TEXT NOT NULL,
    "delivery_type" TEXT NOT NULL,
    "status" "UploadStatus" NOT NULL DEFAULT 'PENDING',
    "version" INTEGER,
    "format" TEXT,
    "bytes" INTEGER,
    "width" INTEGER,
    "height" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attached_at" TIMESTAMP(3),

    CONSTRAINT "uploaded_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "partner_applications" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "type" "PartnerType" NOT NULL,
    "status" "ApplicationStatus" NOT NULL DEFAULT 'DRAFT',
    "submitted_at" TIMESTAMP(3),
    "reviewed_at" TIMESTAMP(3),
    "reviewed_by_id" TEXT,
    "vehicle_type" "VehicleType",
    "vehicle_brand" TEXT,
    "vehicle_year" INTEGER,
    "vehicle_plate" TEXT,
    "vehicle_color" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "partner_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application_items" (
    "id" TEXT NOT NULL,
    "application_id" TEXT NOT NULL,
    "kind" "ApplicationItemKind" NOT NULL,
    "status" "ReviewStatus" NOT NULL DEFAULT 'PENDING',
    "reason" TEXT,
    "asset_id" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "application_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "courier_service_areas" (
    "user_id" TEXT NOT NULL,
    "area_id" TEXT NOT NULL,

    CONSTRAINT "courier_service_areas_pkey" PRIMARY KEY ("user_id","area_id")
);

-- CreateTable
CREATE TABLE "shop_categories" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "shop_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shops" (
    "id" TEXT NOT NULL,
    "owner_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "phone" TEXT,
    "address" TEXT NOT NULL,
    "location" geography(Point,4326) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT false,
    "op_status" "ShopOperationalStatus" NOT NULL DEFAULT 'OPEN',
    "banner_asset_id" TEXT,
    "rating_sum" INTEGER NOT NULL DEFAULT 0,
    "rating_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shops_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shop_categories_on_shops" (
    "shop_id" TEXT NOT NULL,
    "category_id" TEXT NOT NULL,

    CONSTRAINT "shop_categories_on_shops_pkey" PRIMARY KEY ("shop_id","category_id")
);

-- CreateTable
CREATE TABLE "shop_hours" (
    "shop_id" TEXT NOT NULL,
    "day_of_week" INTEGER NOT NULL,
    "open_minute" INTEGER NOT NULL,
    "close_minute" INTEGER NOT NULL,

    CONSTRAINT "shop_hours_pkey" PRIMARY KEY ("shop_id","day_of_week")
);

-- CreateTable
CREATE TABLE "menu_categories" (
    "id" TEXT NOT NULL,
    "shop_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "menu_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "menu_items" (
    "id" TEXT NOT NULL,
    "shop_id" TEXT NOT NULL,
    "category_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "price" INTEGER NOT NULL,
    "photo_asset_id" TEXT,
    "is_available" BOOLEAN NOT NULL DEFAULT true,
    "is_recommended" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "menu_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "favorite_shops" (
    "user_id" TEXT NOT NULL,
    "shop_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "favorite_shops_pkey" PRIMARY KEY ("user_id","shop_id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "service_areas_name_key" ON "service_areas"("name");

-- CreateIndex
CREATE UNIQUE INDEX "uploaded_assets_public_id_key" ON "uploaded_assets"("public_id");

-- CreateIndex
CREATE INDEX "uploaded_assets_status_created_at_idx" ON "uploaded_assets"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "partner_applications_user_id_key" ON "partner_applications"("user_id");

-- CreateIndex
CREATE INDEX "partner_applications_status_type_submitted_at_idx" ON "partner_applications"("status", "type", "submitted_at");

-- CreateIndex
CREATE UNIQUE INDEX "application_items_asset_id_key" ON "application_items"("asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "application_items_application_id_kind_key" ON "application_items"("application_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "shop_categories_slug_key" ON "shop_categories"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "shops_owner_id_key" ON "shops"("owner_id");

-- CreateIndex
CREATE UNIQUE INDEX "shops_banner_asset_id_key" ON "shops"("banner_asset_id");

-- CreateIndex
CREATE INDEX "shops_location_gist" ON "shops" USING GIST ("location");

-- CreateIndex
CREATE INDEX "shops_is_active_idx" ON "shops"("is_active");

-- CreateIndex
CREATE INDEX "shop_categories_on_shops_category_id_idx" ON "shop_categories_on_shops"("category_id");

-- CreateIndex
CREATE UNIQUE INDEX "menu_categories_shop_id_name_key" ON "menu_categories"("shop_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "menu_items_photo_asset_id_key" ON "menu_items"("photo_asset_id");

-- CreateIndex
CREATE INDEX "menu_items_shop_id_deleted_at_idx" ON "menu_items"("shop_id", "deleted_at");

-- CreateIndex
CREATE INDEX "favorite_shops_shop_id_idx" ON "favorite_shops"("shop_id");

-- CreateIndex
CREATE INDEX "audit_logs_entity_type_entity_id_idx" ON "audit_logs"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "audit_logs_actor_id_created_at_idx" ON "audit_logs"("actor_id", "created_at");

-- AddForeignKey
ALTER TABLE "uploaded_assets" ADD CONSTRAINT "uploaded_assets_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_applications" ADD CONSTRAINT "partner_applications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_items" ADD CONSTRAINT "application_items_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "partner_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_items" ADD CONSTRAINT "application_items_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "uploaded_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_service_areas" ADD CONSTRAINT "courier_service_areas_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_service_areas" ADD CONSTRAINT "courier_service_areas_area_id_fkey" FOREIGN KEY ("area_id") REFERENCES "service_areas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shops" ADD CONSTRAINT "shops_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shops" ADD CONSTRAINT "shops_banner_asset_id_fkey" FOREIGN KEY ("banner_asset_id") REFERENCES "uploaded_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shop_categories_on_shops" ADD CONSTRAINT "shop_categories_on_shops_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shop_categories_on_shops" ADD CONSTRAINT "shop_categories_on_shops_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "shop_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shop_hours" ADD CONSTRAINT "shop_hours_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_categories" ADD CONSTRAINT "menu_categories_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "menu_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_photo_asset_id_fkey" FOREIGN KEY ("photo_asset_id") REFERENCES "uploaded_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "favorite_shops" ADD CONSTRAINT "favorite_shops_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "favorite_shops" ADD CONSTRAINT "favorite_shops_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ───────────── Constraint tambahan ─────────────
ALTER TABLE "shop_hours" ADD CONSTRAINT "shop_hours_valid" CHECK ("day_of_week" BETWEEN 1 AND 7 AND "open_minute" BETWEEN 0 AND 1439 AND "close_minute" BETWEEN 0 AND 1439 AND "open_minute" <> "close_minute");
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_price_positive" CHECK ("price" > 0);
ALTER TABLE "shops" ADD CONSTRAINT "shops_rating_valid" CHECK ("rating_sum" >= 0 AND "rating_count" >= 0);
ALTER TABLE "partner_applications" ADD CONSTRAINT "partner_applications_vehicle_year" CHECK ("vehicle_year" IS NULL OR "vehicle_year" BETWEEN 1980 AND 2100);
ALTER TABLE "uploaded_assets" ADD CONSTRAINT "uploaded_assets_delivery_type" CHECK ("delivery_type" IN ('upload', 'authenticated'));
-- Pencarian teks warung & menu (ILIKE) memakai trigram.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX "shops_name_trgm" ON "shops" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "menu_items_name_trgm" ON "menu_items" USING GIN ("name" gin_trgm_ops);

-- ───────────── Data referensi (idempoten) ─────────────
INSERT INTO "shop_categories" ("id", "slug", "name", "sort_order") VALUES
  ('c0mwynsm3d22kvpppy3o4f2ks', 'makanan-berat', 'Makanan berat', 1),
  ('c0mwynsm3e3r8sydr8xvze6vc', 'mie-bakso', 'Mie & bakso', 2),
  ('c0mwynsm3e2rp9g6jej288o36', 'kopi-minuman', 'Kopi & minuman', 3),
  ('c0mwynsm3e1gubelqp7h4ly2v', 'jajanan', 'Jajanan', 4),
  ('c0mwynsm3e2lui3if886ov1g3', 'ayam-bebek', 'Ayam & bebek', 5),
  ('c0mwynsm3ep1iz3i28l2hz2yc', 'sate-bakaran', 'Sate & bakaran', 6),
  ('c0mwynsm3e3ufox95dxnodq23', 'roti-kue', 'Roti & kue', 7),
  ('c0mwynsm3e2g1pn6pt4knff38', 'nasi-goreng', 'Nasi goreng', 8),
  ('c0mwynsm3e2d39isr69czduf6', 'seafood', 'Seafood', 9),
  ('c0mwynsm3e2d1o9q0s5j22l1p', 'martabak', 'Martabak', 10)
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "service_areas" ("id", "name", "city", "active", "updated_at") VALUES
  ('c0mwynsm3e16r2im7u2tomr1l', 'Coblong', 'Bandung', true, now()),
  ('c0mwynsm3e1m7xu9a5w0w6c3i', 'Sukajadi', 'Bandung', true, now()),
  ('c0mwynsm3e2knipk4904ox62y', 'Cicendo', 'Bandung', true, now()),
  ('c0mwynsm3e1anv2efobiosj11', 'Cidadap', 'Bandung', true, now()),
  ('c0mwynsm3eh5bbgsv39f2u27b', 'Bandung Wetan', 'Bandung', true, now()),
  ('c0mwynsm3e5ci5pl7iiohq2jc', 'Sumur Bandung', 'Bandung', true, now()),
  ('c0mwynsm3e36oihxufujze22y', 'Lengkong', 'Bandung', true, now()),
  ('c0mwynsm3er9x77c8msp6h2h3', 'Jatinangor', 'Sumedang', false, now())
ON CONFLICT ("name") DO NOTHING;
