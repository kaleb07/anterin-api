-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "area_id" TEXT;

-- AlterTable
ALTER TABLE "parcels" ADD COLUMN     "area_id" TEXT;

-- AlterTable
ALTER TABLE "service_areas" ADD COLUMN     "area_km2" DOUBLE PRECISION,
ADD COLUMN     "created_by_id" TEXT;

-- CreateTable
CREATE TABLE "service_area_hours" (
    "id" TEXT NOT NULL,
    "area_id" TEXT NOT NULL,
    "days" INTEGER[],
    "open_minute" INTEGER NOT NULL,
    "close_minute" INTEGER NOT NULL,

    CONSTRAINT "service_area_hours_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_area_fees" (
    "area_id" TEXT NOT NULL,
    "food_base" INTEGER,
    "food_base_km" INTEGER,
    "food_per_km" INTEGER,
    "parcel_small" INTEGER,
    "parcel_medium" INTEGER,
    "parcel_large" INTEGER,
    "parcel_per_kg_above3" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_area_fees_pkey" PRIMARY KEY ("area_id")
);

-- CreateIndex
CREATE INDEX "service_area_hours_area_id_idx" ON "service_area_hours"("area_id");

-- CreateIndex
CREATE INDEX "orders_area_id_created_at_idx" ON "orders"("area_id", "created_at");

-- CreateIndex
CREATE INDEX "parcels_area_id_created_at_idx" ON "parcels"("area_id", "created_at");

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_area_id_fkey" FOREIGN KEY ("area_id") REFERENCES "service_areas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parcels" ADD CONSTRAINT "parcels_area_id_fkey" FOREIGN KEY ("area_id") REFERENCES "service_areas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_area_hours" ADD CONSTRAINT "service_area_hours_area_id_fkey" FOREIGN KEY ("area_id") REFERENCES "service_areas"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_area_fees" ADD CONSTRAINT "service_area_fees_area_id_fkey" FOREIGN KEY ("area_id") REFERENCES "service_areas"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ───────────── Guard tambahan (ditulis manual) ─────────────

ALTER TABLE "service_area_hours" ADD CONSTRAINT "service_area_hours_valid" CHECK (
  "open_minute" >= 0 AND "close_minute" <= 1440 AND "open_minute" < "close_minute"
  AND cardinality("days") > 0 AND "days" <@ ARRAY[1,2,3,4,5,6,7]
);
ALTER TABLE "service_area_fees" ADD CONSTRAINT "service_area_fees_non_negative" CHECK (
  coalesce("food_base", 0) >= 0 AND coalesce("food_base_km", 0) >= 0 AND coalesce("food_per_km", 0) >= 0
  AND coalesce("parcel_small", 0) >= 0 AND coalesce("parcel_medium", 0) >= 0
  AND coalesce("parcel_large", 0) >= 0 AND coalesce("parcel_per_kg_above3", 0) >= 0
);
-- Area aktif wajib punya batas & minimal satu layanan.
ALTER TABLE "service_areas" ADD CONSTRAINT "service_areas_active_valid" CHECK (
  NOT "active" OR ("polygon" IS NOT NULL AND ("serves_food" OR "serves_parcel"))
);

-- Luas area dari poligon yang sudah ada (seed Fase 8).
UPDATE "service_areas" SET "area_km2" = round((ST_Area("polygon"::geography) / 1e6)::numeric, 2)
WHERE "polygon" IS NOT NULL;
