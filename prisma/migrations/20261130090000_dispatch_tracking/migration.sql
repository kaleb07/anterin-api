-- CreateEnum
CREATE TYPE "DispatchJobType" AS ENUM ('FOOD', 'PARCEL');

-- CreateEnum
CREATE TYPE "DispatchOfferStatus" AS ENUM ('OFFERED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'CANCELLED');

-- AlterTable
ALTER TABLE "service_areas" ADD COLUMN     "polygon" geometry(Polygon,4326);

-- CreateTable
CREATE TABLE "dispatch_offers" (
    "id" TEXT NOT NULL,
    "job_type" "DispatchJobType" NOT NULL,
    "job_id" TEXT NOT NULL,
    "job_code" TEXT NOT NULL,
    "courier_id" TEXT NOT NULL,
    "status" "DispatchOfferStatus" NOT NULL DEFAULT 'OFFERED',
    "radius_km" INTEGER NOT NULL,
    "distance_meters" INTEGER NOT NULL,
    "offered_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "responded_at" TIMESTAMP(3),

    CONSTRAINT "dispatch_offers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trip_points" (
    "id" TEXT NOT NULL,
    "job_type" "DispatchJobType" NOT NULL,
    "job_id" TEXT NOT NULL,
    "courier_id" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "heading" DOUBLE PRECISION,
    "speed" DOUBLE PRECISION,
    "recorded_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trip_points_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "dispatch_offers_job_type_job_id_offered_at_idx" ON "dispatch_offers"("job_type", "job_id", "offered_at");

-- CreateIndex
CREATE INDEX "dispatch_offers_courier_id_offered_at_idx" ON "dispatch_offers"("courier_id", "offered_at");

-- CreateIndex
CREATE INDEX "dispatch_offers_status_expires_at_idx" ON "dispatch_offers"("status", "expires_at");

-- CreateIndex
CREATE INDEX "trip_points_job_type_job_id_recorded_at_idx" ON "trip_points"("job_type", "job_id", "recorded_at");

-- CreateIndex
CREATE INDEX "trip_points_recorded_at_idx" ON "trip_points"("recorded_at");

-- CreateIndex
CREATE INDEX "service_areas_polygon_gist" ON "service_areas" USING GIST ("polygon");

-- AddForeignKey
ALTER TABLE "dispatch_offers" ADD CONSTRAINT "dispatch_offers_courier_id_fkey" FOREIGN KEY ("courier_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ───────────── Guard tambahan (ditulis manual) ─────────────

-- Satu tawaran aktif per pekerjaan & per kurir (tawaran ditawarkan ke satu kurir sekaligus).
CREATE UNIQUE INDEX "dispatch_offers_one_open_per_job" ON "dispatch_offers" ("job_type", "job_id") WHERE "status" = 'OFFERED';
CREATE UNIQUE INDEX "dispatch_offers_one_open_per_courier" ON "dispatch_offers" ("courier_id") WHERE "status" = 'OFFERED';

ALTER TABLE "service_areas" ADD CONSTRAINT "service_areas_polygon_valid" CHECK ("polygon" IS NULL OR ST_IsValid("polygon"));

-- Poligon PERKIRAAN (persegi kasar, bukan batas administratif resmi) agar filter wilayah kerja &
-- cek area bisa dipakai sejak Fase 8. Admin menggambar batas sebenarnya lewat editor Fase 10b.
UPDATE "service_areas" SET "polygon" = ST_MakeEnvelope(107.600, -6.900, 107.640, -6.865, 4326) WHERE "name" = 'Coblong';
UPDATE "service_areas" SET "polygon" = ST_MakeEnvelope(107.570, -6.900, 107.600, -6.865, 4326) WHERE "name" = 'Sukajadi';
UPDATE "service_areas" SET "polygon" = ST_MakeEnvelope(107.590, -6.865, 107.625, -6.835, 4326) WHERE "name" = 'Cidadap';
UPDATE "service_areas" SET "polygon" = ST_MakeEnvelope(107.565, -6.925, 107.600, -6.900, 4326) WHERE "name" = 'Cicendo';
UPDATE "service_areas" SET "polygon" = ST_MakeEnvelope(107.600, -6.915, 107.640, -6.900, 4326) WHERE "name" = 'Bandung Wetan';
UPDATE "service_areas" SET "polygon" = ST_MakeEnvelope(107.600, -6.930, 107.625, -6.915, 4326) WHERE "name" = 'Sumur Bandung';
UPDATE "service_areas" SET "polygon" = ST_MakeEnvelope(107.625, -6.940, 107.650, -6.915, 4326) WHERE "name" = 'Lengkong';
UPDATE "service_areas" SET "polygon" = ST_MakeEnvelope(107.750, -6.950, 107.790, -6.910, 4326) WHERE "name" = 'Jatinangor';
